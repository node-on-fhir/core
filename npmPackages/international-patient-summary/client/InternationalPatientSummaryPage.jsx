// packages/international-patient-summary/client/InternationalPatientSummaryPage.jsx

import React, { useState, useEffect, useRef } from 'react';
import { Meteor } from 'meteor/meteor';
import { Session } from 'meteor/session';
import { useTracker } from 'meteor/react-meteor-data';

// Use Meteor.useNavigate pattern - shares Router context with main app
let useNavigate;
Meteor.startup(function(){
  useNavigate = Meteor.useNavigate;
});

// Use Meteor.useLocation pattern - shares Router context with main app
let useLocation;
Meteor.startup(function(){
  useLocation = Meteor.useLocation;
});

// Use Meteor.useTheme pattern for Honeycomb dark mode support
let useAppTheme;
Meteor.startup(function(){
  useAppTheme = Meteor.useTheme;
});

// Use Meteor.DynamicFhirViews for resource inspector panel
let DynamicFhirViews;
Meteor.startup(function(){
  DynamicFhirViews = Meteor.DynamicFhirViews;
});

import {
  Box,
  Card,
  CardContent,
  CardHeader,
  Container,
  Typography,
  Tabs,
  Tab,
  Button,
  ButtonGroup,
  Chip,
  MenuItem,
  TextField,
  ToggleButtonGroup,
  ToggleButton,
  Tooltip,
  Snackbar,
  Alert,
  Dialog,
  Slide,
  IconButton,
  useTheme,
  useMediaQuery
} from '@mui/material';

import TabIcon from '@mui/icons-material/Tab';
import ViewDayIcon from '@mui/icons-material/ViewDay';
import CodeIcon from '@mui/icons-material/Code';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import CloseIcon from '@mui/icons-material/Close';
import PrintIcon from '@mui/icons-material/Print';
import ShareIcon from '@mui/icons-material/Share';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DownloadIcon from '@mui/icons-material/Download';
import VisibilityIcon from '@mui/icons-material/Visibility';
import EditIcon from '@mui/icons-material/Edit';
import VerticalSplitIcon from '@mui/icons-material/VerticalSplit';

import { get } from 'lodash';

import AceEditor from 'react-ace';
import 'ace-builds/src-noconflict/mode-json';
import 'ace-builds/src-noconflict/mode-markdown';
import 'ace-builds/src-noconflict/theme-monokai';
import 'ace-builds/src-noconflict/theme-github';
import 'ace-builds/src-noconflict/theme-tomorrow';
import 'ace-builds/src-noconflict/ext-language_tools';

import IPSProblemsSection from './sections/IPSProblemsSection';
import IPSAllergiesSection from './sections/IPSAllergiesSection';
import IPSMedicationsSection from './sections/IPSMedicationsSection';
import IPSImmunizationsSection from './sections/IPSImmunizationsSection';
import IPSDiagnosticResultsSection from './sections/IPSDiagnosticResultsSection';
import IPSProceduresSection from './sections/IPSProceduresSection';
import IPSMedicalDevicesSection from './sections/IPSMedicalDevicesSection';
import IPSVitalSignsSection from './sections/IPSVitalSignsSection';
import IPSSocialHistorySection from './sections/IPSSocialHistorySection';
import IPSPregnancySection from './sections/IPSPregnancySection';
import IPSAdvanceDirectivesSection from './sections/IPSAdvanceDirectivesSection';
import IPSFunctionalStatusSection from './sections/IPSFunctionalStatusSection';
import IPSPlanOfCareSection from './sections/IPSPlanOfCareSection';
import IPSPastProblemsSection from './sections/IPSPastProblemsSection';
import IPSImagingStudiesSection from './sections/IPSImagingStudiesSection';
import IPSSpecimensSection from './sections/IPSSpecimensSection';
import IPSNutritionIntakesSection from './sections/IPSNutritionIntakesSection';
import IPSMolecularSequencesSection from './sections/IPSMolecularSequencesSection';
import GeneratePatientNarrativeModal from './components/GeneratePatientNarrativeModal';
import { collectIPSData, currentNarrativePatientId } from './lib/narrativeEngine.js';
import { formatPatientDisplayName } from '../lib/ipsPromptBuilder.js';
import {
  markdownToFhirXhtml,
  buildIpsComposition,
  buildIpsDocumentBundle
} from '../lib/fhirNarrative.js';
import IpsContent, { ipsSections } from './IpsContent';

const log = (Meteor.Logger ? Meteor.Logger.for('InternationalPatientSummaryPage') : console);

// Initialize session variables
if(Meteor.isClient){
  Session.setDefault('ipsSelectedSection', 0);
}

// Slide transition for mobile inspector dialog (defined outside component to prevent remounting)
const SlideTransition = React.forwardRef(function SlideTransition(transitionProps, ref) {
  return <Slide direction="up" ref={ref} {...transitionProps} />;
});

// ?tab= values match section keys case/punctuation-insensitively, so
// ?tab=procedures, ?tab=diagnosticResults, and ?tab=diagnostic-results all resolve
function normalizeTabKey(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function tabIndexFromParam(param) {
  if (!param) return null;
  const normalized = normalizeTabKey(param);
  const idx = ipsSections.findIndex(function(section) {
    return normalizeTabKey(section.key) === normalized || normalizeTabKey(section.label) === normalized;
  });
  return idx >= 0 ? idx : null;
}

function InternationalPatientSummaryPage(props) {
  log.debug('InternationalPatientSummaryPage.props', { props });

  const theme = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const ipsContentRef = useRef(null);

  // URL params drive the button groups so views are shareable/bookmarkable:
  //   ?layout=accordion|tabbed|editor  — view mode toggle
  //   ?tab=procedures                  — active section in tabbed view (section key; implies layout=tabbed)
  //   ?terse=true                      — All/Terse display mode
  //   ?expanded=true / ?collapsed=true — initial accordion section state
  const searchParams = new URLSearchParams(location.search);
  const expanded = searchParams.get('expanded') === 'true';
  const collapsed = searchParams.get('collapsed') === 'true';

  const validLayouts = ['accordion', 'tabbed', 'editor'];
  const layoutParam = searchParams.get('layout');
  const tabParamIndex = tabIndexFromParam(searchParams.get('tab'));

  const [tabIndex, setTabIndex] = useState(tabParamIndex !== null ? tabParamIndex : 0);
  // ?tab= implies the tabbed view unless ?layout= says otherwise
  const [viewMode, setViewMode] = useState(
    validLayouts.includes(layoutParam)
      ? layoutParam
      : (tabParamIndex !== null ? 'tabbed' : 'accordion')
  );
  const [editorMode, setEditorMode] = useState('preview'); // 'preview' | 'split' | 'edit'
  const [savedCompositions, setSavedCompositions] = useState([]);
  const [activeCompositionId, setActiveCompositionId] = useState('');
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [savingComposition, setSavingComposition] = useState(false);
  const [exportingBundle, setExportingBundle] = useState(false);
  const [narrativeDialogOpen, setNarrativeDialogOpen] = useState(false);
  const [snackbar, setSnackbar] = useState({ open: false, message: '', severity: 'info' });
  const [displayMode, setDisplayMode] = useState(searchParams.get('terse') === 'true' ? 'terse' : 'all');
  const [selectedResource, setSelectedResource] = useState(null);

  // Single source of truth for the active patient's narrative across both IPS
  // and Chronicle Workstation.
  const narrativeContent = useTracker(function() {
    const val = Session.get('ipsComposition');
    return typeof val === 'string' ? val : '';
  }, []);

  const generationMeta = useTracker(function() {
    return Session.get('ipsGenerationMeta') || null;
  }, []);

  // Write button-group state back into the URL (null/undefined deletes the param)
  function updateSearchParams(updates) {
    const params = new URLSearchParams(location.search);
    Object.entries(updates).forEach(function([key, value]) {
      if (value === null || value === undefined) {
        params.delete(key);
      } else {
        params.set(key, value);
      }
    });
    const search = params.toString();
    navigate({ pathname: location.pathname, search: search ? '?' + search : '' }, { replace: true });
  }

  const isDesktop = useMediaQuery(theme.breakpoints.up('lg'));
  const isPanelOpen = selectedResource !== null;

  // Track session variables
  const selectedPatientId = useTracker(function(){
    return Session.get('selectedPatientId');
  }, []);

  const selectedPatient = useTracker(function(){
    return Session.get('selectedPatient');
  }, []);

  // Use Honeycomb's theme system for proper dark mode support
  const appTheme = useAppTheme ? useAppTheme() : { theme: 'light' };
  const isDark = appTheme.theme === 'dark';

  // Theme-aware colors
  const cardBgColor = isDark ? '#1e1e1e' : '#ffffff';
  const cardTextColor = isDark ? 'rgba(255, 255, 255, 0.87)' : 'rgba(0, 0, 0, 0.87)';

  function handleResourceClick(resource) {
    setSelectedResource(resource);
  }

  function handleCloseInspector() {
    setSelectedResource(null);
  }

  function handlePrintIPS() {
    console.log('Printing IPS...');
    window.print();
  }

  async function handleExportBundle() {
    const patientId = currentNarrativePatientId();
    if (!patientId) {
      setSnackbar({ open: true, message: 'Select a patient before exporting an IPS Bundle.', severity: 'warning' });
      return;
    }
    setExportingBundle(true);
    try {
      const compartment = await collectIPSData(patientId);
      const patient = compartment.Patient || selectedPatient;
      const savedComp = (!hasUnsavedChanges && activeCompositionId)
        ? savedCompositions.find(function(c) { return c._id === activeCompositionId; })
        : null;
      const composition = buildIpsComposition({
        patient: patient,
        patientId: patientId,
        patientDisplayName: formatPatientDisplayName(patient),
        narrative: narrativeContent,
        compartment: compartment,
        generationMeta: generationMeta,
        existingComposition: savedComp
      });
      const bundle = buildIpsDocumentBundle({
        composition: composition,
        patient: patient,
        compartment: compartment
      });
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/fhir+json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'ips-bundle-' + new Date().toISOString().slice(0, 10) + '.json';
      anchor.click();
      URL.revokeObjectURL(url);
      setSnackbar({
        open: true,
        message: 'Exported IPS FHIR Document Bundle (' + bundle.entry.length + ' resources).',
        severity: 'success'
      });
    } catch (error) {
      console.error('[InternationalPatientSummaryPage] Bundle export failed:', error);
      setSnackbar({ open: true, message: 'Export failed: ' + (error.reason || error.message), severity: 'error' });
    } finally {
      setExportingBundle(false);
    }
  }

  // Prevent cross-patient narrative leakage on patient switch, and auto-load
  // this patient's saved IPS/TOC Compositions from MongoDB.
  async function loadSavedCompositions(patientId, autoPopulateIfEmpty) {
    if (!patientId) {
      setSavedCompositions([]);
      setActiveCompositionId('');
      return;
    }
    try {
      const list = await Meteor.rpc('ips.listCompositions', { patientId: patientId, limit: 15 });
      const safeList = Array.isArray(list) ? list : [];
      setSavedCompositions(safeList);
      if (autoPopulateIfEmpty && safeList.length > 0 && !Session.get('ipsComposition')) {
        const latest = safeList[0];
        if (latest.narrative) {
          Session.set('ipsComposition', latest.narrative);
          Session.set('ipsCompositionPatientId', patientId);
          setActiveCompositionId(latest._id);
          setHasUnsavedChanges(false);
        }
      }
    } catch (error) {
      log.debug('Could not load saved IPS compositions', { message: error.reason || error.message });
      setSavedCompositions([]);
    }
  }

  useEffect(function() {
    const activePatientId = currentNarrativePatientId();
    const sessionOwner = Session.get('ipsCompositionPatientId');
    // If the user switched directly from another patient, clear the previous
    // patient's narrative so it can never bleed into the new chart.
    if (sessionOwner && activePatientId && sessionOwner !== activePatientId) {
      Session.set('ipsComposition', '');
      Session.set('ipsGenerationMeta', null);
      Session.set('ipsCompositionPatientId', activePatientId);
      setActiveCompositionId('');
      setHasUnsavedChanges(false);
    } else if (!activePatientId) {
      Session.set('ipsComposition', '');
      Session.set('ipsGenerationMeta', null);
      Session.set('ipsCompositionPatientId', '');
      setActiveCompositionId('');
      setHasUnsavedChanges(false);
    }
    if (activePatientId) {
      loadSavedCompositions(activePatientId, true);
    }
  }, [selectedPatientId, get(selectedPatient, '_id')]);

  // Keep tabIndex in sync when the ?tab= param changes underneath us (back/forward)
  useEffect(function() {
    if (tabParamIndex !== null && tabParamIndex !== tabIndex) {
      setTabIndex(tabParamIndex);
    }
  }, [tabParamIndex]);

  function handleTabChange(event, newValue) {
    setTabIndex(newValue);
    Session.set('ipsSelectedSection', newValue);
    updateSearchParams({ tab: get(ipsSections, [newValue, 'key'], null) });
  }

  function handleViewModeChange(event, newMode) {
    if (newMode !== null) {
      setViewMode(newMode);
      updateSearchParams({ layout: newMode });
    }
  }

  function handleDisplayModeChange(newMode) {
    setDisplayMode(newMode);
    updateSearchParams({ terse: newMode === 'terse' ? 'true' : null });
  }

  function handleExpandAll() {
    ipsContentRef.current?.expandAll();
    updateSearchParams({ expanded: 'true', collapsed: null });
  }

  function handleCollapseAll() {
    ipsContentRef.current?.collapseAll();
    updateSearchParams({ collapsed: 'true', expanded: null });
  }

  function handleNarrativeChange(newValue) {
    Session.set('ipsComposition', newValue);
    Session.set('ipsCompositionPatientId', currentNarrativePatientId() || '');
    setHasUnsavedChanges(true);
  }

  function handleCopyNarrative() {
    if (!narrativeContent) { return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(narrativeContent)
        .then(function() { setSnackbar({ open: true, message: 'Summary copied to clipboard.', severity: 'success' }); })
        .catch(function() { setSnackbar({ open: true, message: 'Could not copy to clipboard.', severity: 'error' }); });
    }
  }

  function handleSelectSavedComposition(compositionId) {
    setActiveCompositionId(compositionId);
    const match = savedCompositions.find(function(c) { return c._id === compositionId; });
    if (match && typeof match.narrative === 'string') {
      Session.set('ipsComposition', match.narrative);
      Session.set('ipsCompositionPatientId', currentNarrativePatientId() || '');
      Session.set('ipsGenerationMeta', null);
      setHasUnsavedChanges(false);
    }
  }

  function openNarrativeDialog() {
    setNarrativeDialogOpen(true);
  }

  async function saveComposition() {
    const patientId = currentNarrativePatientId();
    if (!patientId) {
      setSnackbar({ open: true, message: 'Select a patient before saving.', severity: 'warning' });
      return;
    }

    setSavingComposition(true);
    try {
      // Fetch the authoritative server-side compartment so all populated IPS
      // sections (including MedicationRequests, Immunizations, Labs, Devices)
      // are linked cleanly without Minimongo drift.
      const compartment = await collectIPSData(patientId);
      const patient = compartment.Patient || selectedPatient;
      const composition = buildIpsComposition({
        patient: patient,
        patientId: patientId,
        patientDisplayName: formatPatientDisplayName(patient),
        narrative: narrativeContent,
        compartment: compartment,
        generationMeta: generationMeta
      });

      const result = await Meteor.rpc('ips.saveComposition', { composition: composition });
      setHasUnsavedChanges(false);
      setActiveCompositionId(result);
      loadSavedCompositions(patientId, false);
      setSnackbar({
        open: true,
        message: (composition.title || 'IPS Composition') + ' saved (ID: ' + result + ').',
        severity: 'success'
      });
    } catch (error) {
      console.error('Error saving composition:', error);
      setSnackbar({
        open: true,
        message: 'Error saving composition: ' + (error.reason || error.message),
        severity: 'error'
      });
    } finally {
      setSavingComposition(false);
    }
  }


  function renderSectionContent() {
    switch(tabIndex) {
      case 0: return <IPSProblemsSection onResourceClick={handleResourceClick} />;
      case 1: return <IPSAllergiesSection onResourceClick={handleResourceClick} />;
      case 2: return <IPSMedicationsSection onResourceClick={handleResourceClick} />;
      case 3: return <IPSImmunizationsSection onResourceClick={handleResourceClick} />;
      case 4: return <IPSDiagnosticResultsSection onResourceClick={handleResourceClick} />;
      case 5: return <IPSProceduresSection onResourceClick={handleResourceClick} />;
      case 6: return <IPSMedicalDevicesSection onResourceClick={handleResourceClick} />;
      case 7: return <IPSVitalSignsSection onResourceClick={handleResourceClick} />;
      case 8: return <IPSSocialHistorySection onResourceClick={handleResourceClick} />;
      case 9: return <IPSPregnancySection onResourceClick={handleResourceClick} />;
      case 10: return <IPSAdvanceDirectivesSection onResourceClick={handleResourceClick} />;
      case 11: return <IPSFunctionalStatusSection onResourceClick={handleResourceClick} />;
      case 12: return <IPSPlanOfCareSection onResourceClick={handleResourceClick} />;
      case 13: return <IPSPastProblemsSection onResourceClick={handleResourceClick} />;
      case 14: return <IPSImagingStudiesSection onResourceClick={handleResourceClick} />;
      case 15: return <IPSSpecimensSection onResourceClick={handleResourceClick} />;
      case 16: return <IPSNutritionIntakesSection onResourceClick={handleResourceClick} />;
      case 17: return <IPSMolecularSequencesSection onResourceClick={handleResourceClick} />;
      default: return <Typography>Select a section</Typography>;
    }
  }

  // Render the main content (tabs, accordion, or editor)
  function renderMainContent() {
    switch (viewMode) {
      case 'editor': {
        // markdownToFhirXhtml escapes all raw HTML characters before emitting
        // strict FHIR XHTML tags, making it safe to render directly in Preview.
        const previewHtml = narrativeContent ? markdownToFhirXhtml(narrativeContent) : '';
        return (
          <Box sx={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden', gap: 1.5 }}>
            {/* Editor toolbar */}
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, pt: 0.75 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                <ToggleButtonGroup
                  size="small"
                  exclusive
                  value={editorMode}
                  onChange={function(e, next) { if (next) { setEditorMode(next); } }}
                  aria-label="Narrative editor view"
                  sx={{ '& .MuiToggleButton-root': { height: 34, px: 1.25, py: 0, textTransform: 'none' } }}
                >
                  <ToggleButton value="preview">
                    <VisibilityIcon sx={{ fontSize: 16, mr: 0.5 }} /> Preview
                  </ToggleButton>
                  <ToggleButton value="split">
                    <VerticalSplitIcon sx={{ fontSize: 16, mr: 0.5 }} /> Split
                  </ToggleButton>
                  <ToggleButton value="edit">
                    <EditIcon sx={{ fontSize: 16, mr: 0.5 }} /> Edit
                  </ToggleButton>
                </ToggleButtonGroup>

                {savedCompositions.length > 0 && (
                  <TextField
                    select
                    size="small"
                    label="Saved versions"
                    value={activeCompositionId}
                    onChange={function(e) { handleSelectSavedComposition(e.target.value); }}
                    InputProps={{ sx: { height: 34, fontSize: '0.8125rem' } }}
                    InputLabelProps={{ sx: { fontSize: '0.8125rem' } }}
                    sx={{ minWidth: 210 }}
                  >
                    {savedCompositions.map(function(item) {
                      const stamp = item.date ? String(item.date).slice(0, 10) : 'Saved';
                      return (
                        <MenuItem key={item._id} value={item._id}>
                          {stamp} · {item.title}
                        </MenuItem>
                      );
                    })}
                  </TextField>
                )}

                {hasUnsavedChanges && (
                  <Chip size="small" label="Unsaved" color="warning" variant="outlined" />
                )}
              </Box>

              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                <Button
                  variant="contained"
                  size="small"
                  onClick={openNarrativeDialog}
                  sx={{ height: 34, textTransform: 'none' }}
                >
                  Generate Narrative
                </Button>
                <Tooltip title="Copy Markdown narrative">
                  <span>
                    <IconButton size="small" disabled={!narrativeContent} onClick={handleCopyNarrative} aria-label="Copy narrative">
                      <ContentCopyIcon fontSize="small" />
                    </IconButton>
                  </span>
                </Tooltip>
                <Button
                  variant="outlined"
                  size="small"
                  disabled={!narrativeContent || savingComposition}
                  onClick={saveComposition}
                  sx={{ height: 34, textTransform: 'none' }}
                >
                  {savingComposition ? 'Saving…' : 'Save'}
                </Button>
                <Button
                  variant="outlined"
                  size="small"
                  onClick={() => navigate('/compositions')}
                  sx={{ height: 34, textTransform: 'none' }}
                >
                  Compositions
                </Button>
              </Box>
            </Box>

            {/* Generation provenance + truncation notice */}
            {generationMeta && (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                <Chip
                  size="small"
                  variant="outlined"
                  label={(generationMeta.provider || 'llm') + ' · ' + (generationMeta.model || '')}
                />
                {typeof generationMeta.totalResources === 'number' && (
                  <Chip
                    size="small"
                    variant="outlined"
                    label={generationMeta.totalResources + ' record' + (generationMeta.totalResources === 1 ? '' : 's') + ' summarized'}
                  />
                )}
                {generationMeta.deidentified && (
                  <Chip size="small" color="success" variant="outlined" label="De-identified before send" />
                )}
                {generationMeta.truncated && (
                  <Chip size="small" color="warning" label="Output hit token limit — review ending" />
                )}
              </Box>
            )}

            {/* Main preview / split / raw editor surface */}
            <Box sx={{ flex: 1, minHeight: 0, display: 'flex', gap: 1.5, overflow: 'hidden' }}>
              {(editorMode === 'edit' || editorMode === 'split') && (
                <Box sx={{ flex: 1, minWidth: 0, minHeight: 0, border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
                  <AceEditor
                    mode="markdown"
                    theme={isDark ? "monokai" : "tomorrow"}
                    onChange={handleNarrativeChange}
                    value={narrativeContent}
                    name="ips-narrative-editor"
                    editorProps={{ $blockScrolling: true }}
                    width="100%"
                    height="100%"
                    fontSize={14}
                    showPrintMargin={false}
                    showGutter={true}
                    highlightActiveLine={true}
                    wrapEnabled={true}
                    setOptions={{
                      enableBasicAutocompletion: true,
                      enableLiveAutocompletion: true,
                      enableSnippets: false,
                      showLineNumbers: true,
                      tabSize: 2,
                      useWorker: false,
                      wrap: true
                    }}
                  />
                </Box>
              )}

              {(editorMode === 'preview' || editorMode === 'split') && (
                <Box
                  id="ipsNarrativePreview"
                  sx={{
                    flex: 1,
                    minWidth: 0,
                    minHeight: 0,
                    overflow: 'auto',
                    p: 3,
                    border: 1,
                    borderColor: 'divider',
                    borderRadius: 1,
                    bgcolor: 'background.paper',
                    color: 'text.primary',
                    '& h2, & h3, & h4': { mt: 2, mb: 0.75, fontWeight: 600 },
                    '& h2:first-of-type, & h3:first-of-type': { mt: 0 },
                    '& p': { mt: 0, mb: 1.25, lineHeight: 1.65 },
                    '& ul, & ol': { mt: 0, mb: 1.25, pl: 3 },
                    '& li': { mb: 0.4, lineHeight: 1.55 },
                    '& hr': { border: 0, borderTop: '1px solid', borderColor: 'divider', my: 2 },
                    '& table': { width: '100%', borderCollapse: 'collapse', my: 1.5, fontSize: '0.875rem' },
                    '& th, & td': { textAlign: 'left', px: 1.25, py: 0.75, borderBottom: '1px solid', borderColor: 'divider' },
                    '& th': { fontWeight: 600, bgcolor: 'action.hover' }
                  }}
                >
                  {previewHtml ? (
                    <Box dangerouslySetInnerHTML={{ __html: previewHtml }} />
                  ) : (
                    <Box sx={{ py: 6, textAlign: 'center' }}>
                      <Typography variant="body1" sx={{ color: 'text.secondary', mb: 2 }}>
                        No narrative summary yet for this patient.
                      </Typography>
                      <Button variant="contained" size="small" onClick={openNarrativeDialog} sx={{ textTransform: 'none' }}>
                        Generate Narrative
                      </Button>
                    </Box>
                  )}
                </Box>
              )}
            </Box>
          </Box>
        );
      }
      case 'accordion':
        return (
          <Box>
            <Box sx={{ display: 'flex', justifyContent: 'flex-end', mb: 2, gap: 1 }}>
              <ButtonGroup size="small" sx={{
                '& .MuiButton-root': {
                  borderColor: isDark ? 'rgba(255,255,255,0.23)' : undefined
                }
              }}>
                <Button
                  variant={displayMode === 'all' ? 'contained' : 'outlined'}
                  onClick={function() { handleDisplayModeChange('all'); }}
                  sx={{
                    textTransform: 'none',
                    ...(displayMode === 'all' ? {
                      bgcolor: isDark ? 'rgba(144, 202, 249, 0.2)' : undefined,
                      color: isDark ? '#90caf9' : undefined
                    } : {
                      color: isDark ? 'rgba(255,255,255,0.7)' : undefined
                    })
                  }}
                >
                  All
                </Button>
                <Button
                  variant={displayMode === 'terse' ? 'contained' : 'outlined'}
                  onClick={function() { handleDisplayModeChange('terse'); }}
                  sx={{
                    textTransform: 'none',
                    ...(displayMode === 'terse' ? {
                      bgcolor: isDark ? 'rgba(144, 202, 249, 0.2)' : undefined,
                      color: isDark ? '#90caf9' : undefined
                    } : {
                      color: isDark ? 'rgba(255,255,255,0.7)' : undefined
                    })
                  }}
                >
                  Terse
                </Button>
              </ButtonGroup>
              <ButtonGroup variant="outlined" size="small" sx={{
                '& .MuiButton-root': {
                  color: isDark ? 'rgba(255,255,255,0.7)' : undefined,
                  borderColor: isDark ? 'rgba(255,255,255,0.23)' : undefined
                }
              }}>
                <Button onClick={handleExpandAll} startIcon={<ExpandMoreIcon />} sx={{ textTransform: 'none' }}>
                  Expand All
                </Button>
                <Button onClick={handleCollapseAll} startIcon={<ExpandLessIcon />} sx={{ textTransform: 'none' }}>
                  Collapse All
                </Button>
              </ButtonGroup>
            </Box>
            <IpsContent
              ref={ipsContentRef}
              expanded={expanded}
              collapsed={collapsed}
              displayMode={displayMode}
              onResourceClick={handleResourceClick}
              narrativeContent={narrativeContent}
              activeComposition={savedCompositions.find(function(c) { return c._id === activeCompositionId; }) || null}
              hasUnsavedChanges={hasUnsavedChanges}
              onEditNarrative={function() { handleViewModeChange(null, 'editor'); }}
              onGenerateNarrative={openNarrativeDialog}
            />
          </Box>
        );
      case 'tabbed':
      default:
        return (
          <>
            <Box sx={{ borderBottom: 1, borderColor: 'divider' }}>
              <Tabs
                value={tabIndex}
                onChange={handleTabChange}
                variant="scrollable"
                scrollButtons="auto"
              >
                {ipsSections.map(function(section, index) {
                  return (
                    <Tab
                      key={index}
                      label={
                        <Box sx={{ display: 'flex', alignItems: 'center' }}>
                          {section.label}
                          {section.required && <Typography variant="caption" sx={{ ml: 0.5, color: 'error.main' }}>*</Typography>}
                          {section.recommended && <Typography variant="caption" sx={{ ml: 0.5, color: 'warning.main' }}>†</Typography>}
                        </Box>
                      }
                    />
                  );
                })}
              </Tabs>
            </Box>
            <Box sx={{ mt: 3 }}>
              {renderSectionContent()}
            </Box>
          </>
        );
    }
  }

  // Render the resource inspector panel content
  function renderInspectorContent() {
    if (!selectedResource) return null;

    var resourceType = get(selectedResource, 'resourceType', 'Unknown');

    return (
      <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <Box sx={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          px: 2, py: 1.5, flexShrink: 0,
          borderBottom: '1px solid',
          borderColor: isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'
        }}>
          <Typography variant="subtitle1" sx={{ fontWeight: 600, color: cardTextColor }}>
            {resourceType}
          </Typography>
          <IconButton onClick={handleCloseInspector} size="small" sx={{ color: cardTextColor }}>
            <CloseIcon />
          </IconButton>
        </Box>
        <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto', p: 2 }}>
          {DynamicFhirViews
            ? <DynamicFhirViews fhirResource={selectedResource} embedded={true} isDark={isDark} />
            : <pre style={{
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                fontFamily: 'monospace',
                fontSize: '0.85rem',
                lineHeight: 1.6,
                color: isDark ? 'rgba(255, 255, 255, 0.87)' : 'inherit'
              }}>{JSON.stringify(selectedResource, null, 2)}</pre>
          }
        </Box>
      </Box>
    );
  }

  // Single column responsive layout
  function renderSingleColumnLayout() {
    // Focus-aware column (ambiance content focus: left | center | right).
    // StyledContainer supplies the alignment from the zone composition; the
    // sx below overrides its width/padding scheme with this page's animated
    // maxWidth. Plain Box fallback keeps the old centered behavior.
    const FocusColumn = Meteor.StyledContainer || Box;
    const focusAware = !!Meteor.StyledContainer;
    return (
      <Box sx={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        // No page-level bgcolor: StyledMainRouter paints background.default,
        // and on enableAmbiance routes the ambiance background must show
        // through — an opaque wash here was hiding it.
        pt: 3,
        pb: 3,
        overflow: 'hidden'
      }}>
        <FocusColumn maxWidth={false} sx={{
          // Tabbed view goes full-bleed (20px gutters); accordion/editor keep
          // the constrained portrait column with StyledContainer's own gutter
          // scheme (xs 2 / md 3 / xl 200px easement) so the padding matches
          // the other ambiance pages (/patient-chart, /timeline-vertical).
          // maxWidth stays a length in both states so the width change
          // animates instead of jumping.
          maxWidth: viewMode === 'tabbed'
            ? '100%'
            : (isPanelOpen && isDesktop ? 1600 : 1200),
          ...(viewMode === 'tabbed' ? { px: '20px', boxSizing: 'border-box' } : {}),
          ...(focusAware ? {} : {
            width: '100%',
            mx: 'auto',
            px: viewMode === 'tabbed' ? '20px' : { xs: 2, sm: 3 }
          }),
          display: 'flex',
          gap: 3,
          flex: 1,
          minHeight: 0,
          transition: 'max-width 0.4s cubic-bezier(0.4, 0, 0.2, 1), padding 0.4s cubic-bezier(0.4, 0, 0.2, 1)'
        }}>
          {/* Left panel — IPS content */}
          <Box sx={{
            flex: isPanelOpen && isDesktop ? '0 0 50%' : '1 1 100%',
            maxWidth: isPanelOpen && isDesktop ? '50%' : '100%',
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
            transition: 'flex 0.4s cubic-bezier(0.4, 0, 0.2, 1), max-width 0.4s cubic-bezier(0.4, 0, 0.2, 1)'
          }}>
          <Card sx={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
            overflow: 'hidden',
            bgcolor: cardBgColor,
            color: cardTextColor,
            '& .MuiCardHeader-title': { color: cardTextColor },
            '& .MuiCardHeader-subheader': {
              color: isDark ? 'rgba(255, 255, 255, 0.7)' : 'rgba(0, 0, 0, 0.6)'
            },
            '& .MuiToggleButtonGroup-root': {
              borderColor: isDark ? 'rgba(255,255,255,0.23)' : undefined
            },
            '& .MuiToggleButton-root': {
              color: isDark ? cardTextColor : undefined,
              borderColor: isDark ? 'rgba(255,255,255,0.23)' : undefined,
              '&.Mui-selected': {
                bgcolor: isDark ? 'rgba(144, 202, 249, 0.2)' : undefined,
                color: isDark ? '#90caf9' : undefined
              }
            },
            '& .MuiCard-root': {
              bgcolor: isDark ? '#252525' : '#ffffff',
              color: cardTextColor,
              borderColor: isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'
            },
            '& .MuiAvatar-root': {
              bgcolor: isDark ? 'rgba(144, 202, 249, 0.15)' : undefined,
              color: isDark ? '#90caf9' : undefined
            },
            '& .MuiTab-root': { color: cardTextColor },
            '& .MuiTabs-indicator': { backgroundColor: isDark ? '#90caf9' : 'primary.main' },
            '& .MuiPaper-outlined': {
              bgcolor: isDark ? '#1e1e1e' : '#ffffff',
              borderColor: isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'
            },
            '& .MuiTableCell-root': {
              color: cardTextColor,
              borderColor: isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'
            },
            '& .MuiTableCell-head': {
              bgcolor: isDark ? '#252525' : '#fafafa',
              color: cardTextColor,
              fontWeight: 'bold'
            },
            '& .MuiAlert-standardInfo': {
              bgcolor: isDark ? 'rgba(33, 150, 243, 0.15)' : undefined,
              color: isDark ? cardTextColor : undefined
            },
            '& .MuiAlert-standardInfo .MuiAlert-icon': {
              color: isDark ? '#90caf9' : undefined
            },
            '& .MuiChip-colorDefault': {
              color: isDark ? cardTextColor : undefined,
              bgcolor: isDark ? 'rgba(255,255,255,0.08)' : undefined
            },
            '& .MuiChip-outlined': {
              borderColor: isDark ? 'rgba(255,255,255,0.23)' : undefined,
              color: isDark ? cardTextColor : undefined
            }
          }}>
            <CardHeader
              sx={{ flexShrink: 0 }}
              title={viewMode === 'editor' ? "International Patient Summary - Narrative Editor" : "International Patient Summary"}
              subheader={selectedPatient ? `${get(selectedPatient, 'name[0].given[0]')} ${get(selectedPatient, 'name[0].family')}` : 'No patient selected'}
              action={
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  <ToggleButtonGroup
                    value={viewMode}
                    exclusive
                    onChange={handleViewModeChange}
                    size="small"
                    aria-label="view mode"
                    sx={{
                      '& .MuiToggleButton-root': {
                        height: 36,
                        px: 1.5,
                        py: 0,
                        fontSize: '0.8125rem',
                        '& .MuiSvgIcon-root': { fontSize: 18 }
                      }
                    }}
                  >
                    <ToggleButton value="accordion" aria-label="accordion view">
                      <ViewDayIcon sx={{ mr: 0.5 }} /> Accordion
                    </ToggleButton>
                    <ToggleButton value="tabbed" aria-label="tabbed view">
                      <TabIcon sx={{ mr: 0.5 }} /> Tabbed
                    </ToggleButton>
                    <ToggleButton value="editor" aria-label="editor view">
                      <CodeIcon sx={{ mr: 0.5 }} /> Editor
                    </ToggleButton>
                  </ToggleButtonGroup>
                  <Button
                    id="international-patient-summary-print-btn"
                    variant="outlined"
                    size="small"
                    startIcon={<PrintIcon sx={{ fontSize: '18px !important' }} />}
                    onClick={handlePrintIPS}
                    sx={{
                      height: 36,
                      px: 1.5,
                      py: 0,
                      fontSize: '0.8125rem',
                      textTransform: 'none',
                      color: isDark ? 'rgba(255,255,255,0.7)' : undefined,
                      borderColor: isDark ? 'rgba(255,255,255,0.23)' : undefined
                    }}
                  >
                    Print
                  </Button>
                  <Button
                    id="international-patient-summary-share-btn"
                    variant="outlined"
                    size="small"
                    disabled={exportingBundle}
                    startIcon={<DownloadIcon sx={{ fontSize: '18px !important' }} />}
                    onClick={handleExportBundle}
                    sx={{
                      height: 36,
                      px: 1.5,
                      py: 0,
                      fontSize: '0.8125rem',
                      textTransform: 'none',
                      color: isDark ? 'rgba(255,255,255,0.7)' : undefined,
                      borderColor: isDark ? 'rgba(255,255,255,0.23)' : undefined
                    }}
                  >
                    {exportingBundle ? 'Exporting…' : 'Export Bundle'}
                  </Button>
                </Box>
              }
            />
            <CardContent sx={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column' }}>
              {renderMainContent()}
            </CardContent>
          </Card>

          {viewMode !== 'editor' && (
            <Box sx={{ mt: 2, flexShrink: 0 }}>
              <Typography variant="caption" sx={{ color: isDark ? 'rgba(255,255,255,0.6)' : 'rgba(0,0,0,0.6)' }}>
                * Required sections | † Recommended sections | Others are optional
              </Typography>
            </Box>
          )}
          </Box>

          {/* Right panel — Resource Inspector (desktop only) */}
          {isDesktop && (
            <Box sx={{
              flex: isPanelOpen ? '0 0 50%' : '0 0 0%',
              maxWidth: isPanelOpen ? '50%' : '0%',
              opacity: isPanelOpen ? 1 : 0,
              overflow: isPanelOpen ? 'visible' : 'clip',
              transition: 'flex 0.4s cubic-bezier(0.4, 0, 0.2, 1), max-width 0.4s cubic-bezier(0.4, 0, 0.2, 1), opacity 0.3s ease 0.1s'
            }}>
              {isPanelOpen && (
                <Card sx={{
                  position: 'sticky',
                  top: 'calc(var(--header-height, 128px) + 20px)',
                  height: 'calc(100vh - var(--header-height, 128px) - 40px)',
                  display: 'flex',
                  flexDirection: 'column',
                  overflowY: 'auto',
                  bgcolor: cardBgColor,
                  color: cardTextColor,
                  border: '1px solid',
                  borderColor: isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)',
                  '& .MuiTableCell-root': {
                    color: cardTextColor,
                    borderColor: isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'
                  }
                }}>
                  {renderInspectorContent()}
                </Card>
              )}
            </Box>
          )}
        </FocusColumn>
      </Box>
    );
  }


  return (
    <Box id="internationalPatientSummaryPage" sx={{ height: '100%' }}>
      {renderSingleColumnLayout()}

      {/* Mobile Dialog — Resource Inspector (below lg breakpoint) */}
      {!isDesktop && (
        <Dialog
          fullScreen
          open={isPanelOpen}
          onClose={handleCloseInspector}
          TransitionComponent={SlideTransition}
          PaperProps={{
            sx: {
              bgcolor: cardBgColor,
              color: cardTextColor
            }
          }}
        >
          {renderInspectorContent()}
        </Dialog>
      )}

      <GeneratePatientNarrativeModal
        open={narrativeDialogOpen}
        onClose={() => setNarrativeDialogOpen(false)}
        onGenerated={function() { setHasUnsavedChanges(true); }}
      />
      
      <Snackbar
        open={snackbar.open}
        autoHideDuration={6000}
        onClose={() => setSnackbar({ ...snackbar, open: false })}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          onClose={() => setSnackbar({ ...snackbar, open: false })}
          severity={snackbar.severity}
          sx={{
            width: '100%',
            ...(isDark && {
              bgcolor: snackbar.severity === 'success'
                ? 'rgba(46, 125, 50, 0.15)'
                : snackbar.severity === 'error'
                  ? 'rgba(211, 47, 47, 0.15)'
                  : 'rgba(33, 150, 243, 0.15)',
              color: 'rgba(255, 255, 255, 0.87)',
              '& .MuiAlert-icon': {
                color: snackbar.severity === 'success' ? '#66bb6a'
                  : snackbar.severity === 'error' ? '#f44336'
                  : '#90caf9'
              }
            })
          }}
        >
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
}

export default InternationalPatientSummaryPage;
