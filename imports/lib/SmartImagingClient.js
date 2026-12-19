// imports/lib/SmartImagingClient.js
// Pure SMART Imaging Access IG client helpers (CommonJS for dual-context:
// Meteor client/server bundle + node --test).
//
// Implements:
//  - StudyInstanceUID extraction from FHIR ImagingStudy
//  - SmartWadoEndpoint resolution (contained #id, included Endpoint/{id}, series-level fallback)
//  - Standard WADO-RS URL construction
//  - Binary multipart/related; type="application/dicom" response parser
//  - Searchset Bundle normalization (ImagingStudy + _include=ImagingStudy:endpoint)

function bareUid(value) {
  return value ? String(value).replace(/^urn:oid:/, '').trim() : null;
}

function extractStudyUid(imagingStudy) {
  if (!imagingStudy) return null;
  const identifiers = Array.isArray(imagingStudy.identifier) ? imagingStudy.identifier : [];
  const dicomIdent = identifiers.find(function(i) {
    return i && (i.system === 'urn:dicom:uid' || (typeof i.value === 'string' && i.value.startsWith('urn:oid:')));
  });
  if (dicomIdent && dicomIdent.value) {
    return bareUid(dicomIdent.value);
  }
  return null;
}

function resolveEndpointRef(ref, contained, includedEndpoints) {
  if (!ref || typeof ref.reference !== 'string') return null;
  const target = ref.reference.trim();
  if (target.startsWith('#')) {
    const localId = target.slice(1);
    return (contained || []).find(function(r) { return r && r.resourceType === 'Endpoint' && r.id === localId; }) || null;
  }
  const idPart = target.replace(/^Endpoint\//, '');
  return (includedEndpoints || []).find(function(ep) {
    return ep && ep.resourceType === 'Endpoint' && (ep.id === idPart || ep._id === idPart);
  }) || null;
}

function endpointConnectionCode(endpoint) {
  if (!endpoint || !endpoint.connectionType) return '';
  return String(endpoint.connectionType.code || '').toLowerCase();
}

/**
 * Resolve the best DICOMweb Endpoint for an ImagingStudy per SMART Imaging Access IG.
 * Prefers connectionType.code === 'dicom-wado-rs', falls back to 'dicom-wado-uri'.
 * Checks study-level ImagingStudy.endpoint first, then series-level endpoint.
 */
function resolveSmartWadoEndpoint(imagingStudy, includedEndpoints) {
  if (!imagingStudy) return null;
  const contained = Array.isArray(imagingStudy.contained) ? imagingStudy.contained : [];
  const refs = [];

  if (Array.isArray(imagingStudy.endpoint)) {
    imagingStudy.endpoint.forEach(function(r) { refs.push(r); });
  }
  if (Array.isArray(imagingStudy.series)) {
    imagingStudy.series.forEach(function(s) {
      if (s && Array.isArray(s.endpoint)) {
        s.endpoint.forEach(function(r) { refs.push(r); });
      }
    });
  }

  const resolved = refs
    .map(function(r) { return resolveEndpointRef(r, contained, includedEndpoints); })
    .filter(function(ep) { return ep && ep.status !== 'off' && ep.status !== 'entered-in-error' && ep.address; });

  const wadoRs = resolved.find(function(ep) { return endpointConnectionCode(ep) === 'dicom-wado-rs'; });
  if (wadoRs) {
    return {
      id: wadoRs.id || wadoRs._id || null,
      name: wadoRs.name || 'SMART WADO-RS Endpoint',
      connectionType: 'dicom-wado-rs',
      address: String(wadoRs.address).replace(/\/+$/, '')
    };
  }

  const wadoUri = resolved.find(function(ep) { return endpointConnectionCode(ep) === 'dicom-wado-uri'; });
  if (wadoUri) {
    return {
      id: wadoUri.id || wadoUri._id || null,
      name: wadoUri.name || 'WADO-URI Endpoint',
      connectionType: 'dicom-wado-uri',
      address: String(wadoUri.address).replace(/\/+$/, '')
    };
  }

  return null;
}

function buildWadoRsUrls(wadoBaseUrl, studyUid, seriesUid, instanceUid) {
  const base = String(wadoBaseUrl || '').replace(/\/+$/, '');
  const sUid = encodeURIComponent(bareUid(studyUid) || '');
  const urls = {
    study: base + '/studies/' + sUid,
    studyMetadata: base + '/studies/' + sUid + '/metadata'
  };
  if (seriesUid) {
    const serUid = encodeURIComponent(bareUid(seriesUid));
    urls.series = urls.study + '/series/' + serUid;
    urls.seriesMetadata = urls.series + '/metadata';
    if (instanceUid) {
      const iUid = encodeURIComponent(bareUid(instanceUid));
      urls.instance = urls.series + '/instances/' + iUid;
      urls.instanceMetadata = urls.instance + '/metadata';
      urls.frames = function(frameList) {
        return urls.instance + '/frames/' + encodeURIComponent(String(frameList));
      };
    }
  }
  return urls;
}

function parseContentTypeBoundary(contentType) {
  if (!contentType) return null;
  const match = String(contentType).match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  return match ? (match[1] || match[2]) : null;
}

function indexOfSubarray(haystack, needle, fromIndex) {
  const start = fromIndex || 0;
  const limit = haystack.length - needle.length;
  for (let i = start; i <= limit; i++) {
    let matched = true;
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return i;
  }
  return -1;
}

/**
 * Parse a WADO-RS multipart/related binary response into an array of parts:
 *   [{ headers: { 'content-type': ... }, body: Buffer }]
 */
function parseMultipartDicom(rawBuffer, contentType) {
  const buf = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer);
  const boundary = parseContentTypeBoundary(contentType);
  if (!boundary) {
    // Single-part application/dicom fallback
    if (String(contentType || '').toLowerCase().includes('application/dicom')) {
      return [{ headers: { 'content-type': String(contentType) }, body: buf }];
    }
    return [];
  }

  const delimiter = Buffer.from('--' + boundary);
  const headerSep = Buffer.from('\r\n\r\n');
  const parts = [];

  let pos = indexOfSubarray(buf, delimiter, 0);
  while (pos !== -1) {
    let partStart = pos + delimiter.length;
    // Closing delimiter "--boundary--"
    if (buf[partStart] === 0x2d && buf[partStart + 1] === 0x2d) break;
    // Skip CRLF after delimiter
    if (buf[partStart] === 0x0d && buf[partStart + 1] === 0x0a) partStart += 2;
    else if (buf[partStart] === 0x0a) partStart += 1;

    const nextPos = indexOfSubarray(buf, delimiter, partStart);
    if (nextPos === -1) break;

    // Trim trailing CRLF before next delimiter
    let partEnd = nextPos;
    if (partEnd >= 2 && buf[partEnd - 2] === 0x0d && buf[partEnd - 1] === 0x0a) partEnd -= 2;
    else if (partEnd >= 1 && buf[partEnd - 1] === 0x0a) partEnd -= 1;

    const sepIdx = indexOfSubarray(buf, headerSep, partStart);
    if (sepIdx !== -1 && sepIdx < partEnd) {
      const headerText = buf.subarray(partStart, sepIdx).toString('utf8');
      const headers = {};
      headerText.split(/\r?\n/).forEach(function(line) {
        const colon = line.indexOf(':');
        if (colon > 0) {
          headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
        }
      });
      const body = buf.subarray(sepIdx + headerSep.length, partEnd);
      if (body.length > 0) {
        parts.push({ headers: headers, body: body });
      }
    }

    pos = nextPos;
  }

  return parts;
}

/**
 * Normalize a FHIR Searchset Bundle from:
 *   GET {fhirBaseUrl}/ImagingStudy?patient={id}&_include=ImagingStudy:endpoint
 */
function normalizeDiscoveredStudies(bundle) {
  if (!bundle || !Array.isArray(bundle.entry)) return [];
  const resources = bundle.entry.map(function(e) { return e && e.resource; }).filter(Boolean);
  const endpoints = resources.filter(function(r) { return r.resourceType === 'Endpoint'; });
  const studies = resources.filter(function(r) { return r.resourceType === 'ImagingStudy'; });

  return studies.map(function(study) {
    const modalities = Array.from(new Set(
      (study.modality || []).map(function(m) { return m && m.code; })
        .concat((study.series || []).map(function(s) { return s && s.modality && s.modality.code; }))
        .filter(Boolean)
    ));
    return {
      id: study.id || study._id || null,
      studyInstanceUid: extractStudyUid(study),
      description: study.description || 'Imaging Study',
      started: study.started || null,
      status: study.status || 'available',
      modalities: modalities,
      numberOfSeries: study.numberOfSeries || (study.series ? study.series.length : 0),
      numberOfInstances: study.numberOfInstances || 0,
      wadoEndpoint: resolveSmartWadoEndpoint(study, endpoints),
      imagingStudy: study
    };
  });
}

module.exports = {
  bareUid,
  extractStudyUid,
  resolveSmartWadoEndpoint,
  buildWadoRsUrls,
  parseContentTypeBoundary,
  parseMultipartDicom,
  normalizeDiscoveredStudies
};
