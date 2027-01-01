// packages/international-patient-summary/client/IpsContent.jsx

import React, { useState, useImperativeHandle, forwardRef } from 'react';
import { Meteor } from 'meteor/meteor';
import { Session } from 'meteor/session';
import { useTracker } from 'meteor/react-meteor-data';

import {
  Box,
  Button,
  Card,
  CardContent,
  CardHeader,
  Chip,
  Typography,
  IconButton,
  Divider,
  Avatar,
  Collapse,
  useTheme
} from '@mui/material';

import { alpha } from '@mui/material/styles';

import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ArticleOutlinedIcon from '@mui/icons-material/ArticleOutlined';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import AutoAwesomeOutlinedIcon from '@mui/icons-material/AutoAwesomeOutlined';
import LocalHospitalIcon from '@mui/icons-material/LocalHospital';
import WarningIcon from '@mui/icons-material/Warning';
import MedicationIcon from '@mui/icons-material/Medication';
import VaccinesIcon from '@mui/icons-material/Vaccines';
import BiotechIcon from '@mui/icons-material/Biotech';
import MedicalServicesIcon from '@mui/icons-material/MedicalServices';
import DevicesIcon from '@mui/icons-material/Devices';
import MonitorHeartIcon from '@mui/icons-material/MonitorHeart';
import PeopleIcon from '@mui/icons-material/People';
import PregnantWomanIcon from '@mui/icons-material/PregnantWoman';
import GavelIcon from '@mui/icons-material/Gavel';
import AccessibilityIcon from '@mui/icons-material/Accessibility';
import AssignmentIcon from '@mui/icons-material/Assignment';
import HistoryIcon from '@mui/icons-material/History';
import ImageIcon from '@mui/icons-material/Image';
import ColorizeIcon from '@mui/icons-material/Colorize';
import RestaurantIcon from '@mui/icons-material/Restaurant';
import ScienceIcon from '@mui/icons-material/Science';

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
import { markdownToFhirXhtml } from '../lib/fhirNarrative.js';

// Use Meteor.useTheme pattern for Honeycomb dark mode support
let useAppTheme;
Meteor.startup(function(){
  useAppTheme = Meteor.useTheme;
});

// IPS Sections according to the specification
export const ipsSections = [
  { label: 'Problems',            key: 'problems',          required: true,      icon: <LocalHospitalIcon /> },
  { label: 'Allergies',           key: 'allergies',         required: true,      icon: <WarningIcon /> },
  { label: 'Medications',         key: 'medications',       required: true,      icon: <MedicationIcon /> },
  { label: 'Immunizations',       key: 'immunizations',     recommended: true,   icon: <VaccinesIcon /> },
  { label: 'Diagnostic Results',  key: 'diagnosticResults', recommended: true,   icon: <BiotechIcon /> },
  { label: 'Procedures',          key: 'procedures',        recommended: true,   icon: <MedicalServicesIcon /> },
  { label: 'Medical Devices',     key: 'medicalDevices',    recommended: true,   icon: <DevicesIcon /> },
  { label: 'Vital Signs',         key: 'vitalSigns',        optional: true,      icon: <MonitorHeartIcon /> },
  { label: 'Social History',      key: 'socialHistory',     optional: true,      icon: <PeopleIcon /> },
  { label: 'Pregnancy',           key: 'pregnancy',         optional: true,      icon: <PregnantWomanIcon /> },
  { label: 'Advance Directives',  key: 'advanceDirectives', optional: true,      icon: <GavelIcon /> },
  { label: 'Functional Status',   key: 'functionalStatus',  optional: true,      icon: <AccessibilityIcon /> },
  { label: 'Plan of Care',        key: 'planOfCare',        optional: true,      icon: <AssignmentIcon /> },
  { label: 'Past Problems',       key: 'pastProblems',      optional: true,      icon: <HistoryIcon /> },
  { label: 'Imaging Studies',      key: 'imagingStudies',      optional: true,      icon: <ImageIcon /> },
  { label: 'Specimens',            key: 'specimens',           optional: true,      icon: <ColorizeIcon /> },
  { label: 'Nutrition Intakes',    key: 'nutritionIntakes',    optional: true,      icon: <RestaurantIcon /> },
  { label: 'Molecular Sequences',  key: 'molecularSequences',  optional: true,      icon: <ScienceIcon /> }
];

const sectionComponents = [
  <IPSProblemsSection />,
  <IPSAllergiesSection />,
  <IPSMedicationsSection />,
  <IPSImmunizationsSection />,
  <IPSDiagnosticResultsSection />,
  <IPSProceduresSection />,
  <IPSMedicalDevicesSection />,
  <IPSVitalSignsSection />,
  <IPSSocialHistorySection />,
  <IPSPregnancySection />,
  <IPSAdvanceDirectivesSection />,
  <IPSFunctionalStatusSection />,
  <IPSPlanOfCareSection />,
  <IPSPastProblemsSection />,
  <IPSImagingStudiesSection />,
  <IPSSpecimensSection />,
  <IPSNutritionIntakesSection />,
  <IPSMolecularSequencesSection />
];

function buildInitialExpanded(expanded, collapsed) {
  if (collapsed) {
    const none = {};
    ipsSections.forEach(function(s) {
      none[s.key] = false;
    });
    return none;
  }
  if (expanded) {
    const all = {};
    ipsSections.forEach(function(s) {
      all[s.key] = true;
    });
    return all;
  }
  return {
    problems: true,
    allergies: true,
    medications: true,
    immunizations: false,
    diagnosticResults: false,
    procedures: false,
    medicalDevices: false,
    vitalSigns: false,
    socialHistory: false,
    pregnancy: false,
    advanceDirectives: false,
    functionalStatus: false,
    planOfCare: false,
    pastProblems: false,
    imagingStudies: false,
    specimens: false,
    nutritionIntakes: false,
    molecularSequences: false
  };
}

const IpsContent = forwardRef(function IpsContent(props, ref) {
  const {
    expanded,
    collapsed,
    displayMode,
    onResourceClick,
    narrativeContent,
    activeComposition,
    hasUnsavedChanges,
    onEditNarrative,
    onGenerateNarrative
  } = props;
  const theme = useTheme();

  const [narrativeExpanded, setNarrativeExpanded] = useState(function() {
    return !collapsed;
  });
  const [expandedSections, setExpandedSections] = useState(function() {
    return buildInitialExpanded(expanded, collapsed);
  });

  // Honeycomb dark mode
  const appTheme = useAppTheme ? useAppTheme() : { theme: 'light' };
  const isDark = appTheme.theme === 'dark';
  const cardBgColor = isDark ? '#1e1e1e' : '#ffffff';
  const cardTextColor = isDark ? 'rgba(255, 255, 255, 0.87)' : 'rgba(0, 0, 0, 0.87)';

  // Reactive collection counts for each IPS section
  const sectionCounts = useTracker(function() {
    const counts = {};
    const C = window.Collections || {};

    counts.problems = C.Conditions ? C.Conditions.find({}).count() : 0;
    counts.allergies = C.AllergyIntolerances ? C.AllergyIntolerances.find({}).count() : 0;

    const medStatements = C.MedicationStatements ? C.MedicationStatements.find({}).count() : 0;
    const medRequests = C.MedicationRequests ? C.MedicationRequests.find({}).count() : 0;
    counts.medications = medStatements + medRequests;

    counts.immunizations = C.Immunizations ? C.Immunizations.find({}).count() : 0;

    const labObs = C.Observations ? C.Observations.find({ 'category.coding.code': { $in: ['laboratory', 'vital-signs'] } }).count() : 0;
    const diagReports = C.DiagnosticReports ? C.DiagnosticReports.find({}).count() : 0;
    counts.diagnosticResults = labObs + diagReports;

    counts.procedures = C.Procedures ? C.Procedures.find({}).count() : 0;
    counts.medicalDevices = C.Devices ? C.Devices.find({}).count() : 0;
    counts.vitalSigns = C.Observations ? C.Observations.find({ 'category.coding.code': 'vital-signs' }).count() : 0;

    counts.socialHistory = C.Observations ? C.Observations.find({ 'category.coding.code': 'social-history' }).count() : 0;
    counts.pregnancy = C.Observations ? C.Observations.find({ 'code.coding.code': { $in: ['82810-3', '11636-8', '11637-6', '11638-4', '11639-2', '11640-0', '33065-4'] } }).count() : 0;
    counts.advanceDirectives = C.Consents ? C.Consents.find({}).count() : 0;
    counts.functionalStatus = C.ClinicalImpressions ? C.ClinicalImpressions.find({}).count() : 0;
    counts.planOfCare = C.CarePlans ? C.CarePlans.find({}).count() : 0;
    counts.pastProblems = C.Conditions ? C.Conditions.find({ 'clinicalStatus.coding.0.code': { $in: ['inactive', 'resolved', 'remission'] } }).count() : 0;

    counts.imagingStudies = C.ImagingStudies ? C.ImagingStudies.find({}).count() : 0;
    counts.specimens = C.Specimens ? C.Specimens.find({}).count() : 0;
    counts.nutritionIntakes = C.NutritionIntakes ? C.NutritionIntakes.find({}).count() : 0;
    counts.molecularSequences = C.MolecularSequences ? C.MolecularSequences.find({}).count() : 0;

    return counts;
  }, []);

  function toggleSection(sectionKey) {
    setExpandedSections(function(prev) {
      return { ...prev, [sectionKey]: !prev[sectionKey] };
    });
  }

  function expandAll() {
    const all = {};
    ipsSections.forEach(function(s) {
      all[s.key] = true;
    });
    setNarrativeExpanded(true);
    setExpandedSections(all);
  }

  function collapseAll() {
    const all = {};
    ipsSections.forEach(function(s) {
      all[s.key] = false;
    });
    setNarrativeExpanded(false);
    setExpandedSections(all);
  }

  useImperativeHandle(ref, function() {
    return { expandAll, collapseAll };
  });

  const isTerse = displayMode === 'terse';

  const requiredSections = ipsSections.filter(function(s) {
    return s.required && (!isTerse || sectionCounts[s.key] > 0);
  });
  const recommendedSections = ipsSections.filter(function(s) {
    return s.recommended && (!isTerse || sectionCounts[s.key] > 0);
  });
  const optionalSections = ipsSections.filter(function(s) {
    return s.optional && (!isTerse || sectionCounts[s.key] > 0);
  });

  function renderSectionCard(section) {
    const idx = ipsSections.indexOf(section);
    return (
      <Card key={section.key} sx={{
        mb: 2, borderRadius: 2,
        bgcolor: cardBgColor,
        color: cardTextColor,
        boxShadow: isDark ? '0 2px 12px rgba(0,0,0,0.3)' : '0 2px 12px rgba(0,0,0,0.08)',
        border: '1px solid', borderColor: isDark ? 'rgba(255,255,255,0.12)' : 'divider',
        transition: 'all 0.3s ease',
        '&:hover': {
          boxShadow: isDark ? '0 4px 20px rgba(0,0,0,0.4)' : '0 4px 20px rgba(0,0,0,0.12)',
          transform: 'translateY(-2px)'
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
        },
        '& .MuiPaper-root': {
          bgcolor: isDark ? '#1e1e1e' : '#ffffff',
          borderColor: isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'
        },
        '& .MuiIconButton-root': {
          color: cardTextColor
        }
      }}>
        <CardHeader
          avatar={
            <Avatar sx={{
              bgcolor: isDark ? 'rgba(144, 202, 249, 0.15)' : alpha(theme.palette.primary.main, 0.1),
              color: isDark ? '#90caf9' : theme.palette.primary.main
            }}>
              {section.icon}
            </Avatar>
          }
          action={
            <IconButton onClick={function() { toggleSection(section.key); }} size="small" sx={{ color: cardTextColor }}>
              {expandedSections[section.key] ? <ExpandLessIcon /> : <ExpandMoreIcon />}
            </IconButton>
          }
          title={
            <Box display="flex" alignItems="center" gap={1.5}>
              <Typography variant="h6" sx={{ color: cardTextColor }}>{section.label}</Typography>
              <Chip
                label={sectionCounts[section.key] || 0}
                size="small"
                sx={{
                  bgcolor: isDark ? 'rgba(144, 202, 249, 0.15)' : alpha(theme.palette.primary.main, 0.1),
                  color: isDark ? '#90caf9' : theme.palette.primary.main,
                  fontWeight: 600
                }}
              />
            </Box>
          }
          sx={{ cursor: 'pointer' }}
          onClick={function() { toggleSection(section.key); }}
        />
        <Collapse in={expandedSections[section.key]} timeout="auto" unmountOnExit>
          <Divider />
          <CardContent sx={{ pt: 2, pb: 2 }}>
            {onResourceClick
              ? React.cloneElement(sectionComponents[idx], { onResourceClick: onResourceClick })
              : sectionComponents[idx]}
          </CardContent>
        </Collapse>
      </Card>
    );
  }

  function renderCategoryHeader(label) {
    return (
      <Box sx={{ mb: 2, mt: 1 }}>
        <Typography variant="overline" sx={{
          fontWeight: 600,
          letterSpacing: 1.5,
          color: isDark ? 'rgba(255, 255, 255, 0.7)' : 'rgba(0, 0, 0, 0.6)'
        }}>
          {label}
        </Typography>
      </Box>
    );
  }

  const hasNarrative = typeof narrativeContent === 'string' && narrativeContent.trim().length > 0;
  const showNarrativeCard = hasNarrative || !isTerse;
  const narrativeHtml = hasNarrative ? markdownToFhirXhtml(narrativeContent) : '';
  const savedDateLabel = activeComposition && activeComposition.date
    ? String(activeComposition.date).slice(0, 10)
    : '';

  const allEmpty = !hasNarrative && requiredSections.length === 0 && recommendedSections.length === 0 && optionalSections.length === 0;

  return (
    <Box>
      {showNarrativeCard && (
        <Card id="ipsNarrativeSummaryCard" sx={{
          mb: 2.5, borderRadius: 2,
          bgcolor: cardBgColor,
          color: cardTextColor,
          boxShadow: isDark ? '0 2px 12px rgba(0,0,0,0.3)' : '0 2px 12px rgba(0,0,0,0.08)',
          border: '1px solid', borderColor: isDark ? 'rgba(255,255,255,0.12)' : 'divider'
        }}>
          <CardHeader
            avatar={
              <Avatar sx={{
                bgcolor: isDark ? 'rgba(144, 202, 249, 0.15)' : alpha(theme.palette.primary.main, 0.1),
                color: isDark ? '#90caf9' : theme.palette.primary.main
              }}>
                <ArticleOutlinedIcon />
              </Avatar>
            }
            action={
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                {hasNarrative && typeof onEditNarrative === 'function' && (
                  <Button
                    size="small"
                    variant="outlined"
                    startIcon={<EditOutlinedIcon sx={{ fontSize: 15 }} />}
                    onClick={function(e) { e.stopPropagation(); onEditNarrative(); }}
                    sx={{ textTransform: 'none', height: 30, fontSize: '0.78rem' }}
                  >
                    Edit
                  </Button>
                )}
                {!hasNarrative && typeof onGenerateNarrative === 'function' && (
                  <Button
                    size="small"
                    variant="contained"
                    startIcon={<AutoAwesomeOutlinedIcon sx={{ fontSize: 15 }} />}
                    onClick={function(e) { e.stopPropagation(); onGenerateNarrative(); }}
                    sx={{ textTransform: 'none', height: 30, fontSize: '0.78rem' }}
                  >
                    Generate Narrative
                  </Button>
                )}
                {hasNarrative && (
                  <IconButton
                    onClick={function(e) { e.stopPropagation(); setNarrativeExpanded(!narrativeExpanded); }}
                    size="small"
                    sx={{ color: cardTextColor }}
                  >
                    {narrativeExpanded ? <ExpandLessIcon /> : <ExpandMoreIcon />}
                  </IconButton>
                )}
              </Box>
            }
            title={
              <Box display="flex" alignItems="center" gap={1.25} flexWrap="wrap">
                <Typography variant="h6" sx={{ color: cardTextColor }}>
                  {(activeComposition && activeComposition.title) || 'Narrative Summary'}
                </Typography>
                {hasNarrative && !hasUnsavedChanges && savedDateLabel && (
                  <Chip
                    label={'Saved ' + savedDateLabel}
                    size="small"
                    color="success"
                    variant="outlined"
                    sx={{ height: 22, fontSize: '0.72rem' }}
                  />
                )}
                {hasNarrative && hasUnsavedChanges && (
                  <Chip
                    label="Unsaved draft"
                    size="small"
                    color="warning"
                    variant="outlined"
                    sx={{ height: 22, fontSize: '0.72rem' }}
                  />
                )}
                {!hasNarrative && (
                  <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                    None saved yet
                  </Typography>
                )}
              </Box>
            }
            sx={{ cursor: hasNarrative ? 'pointer' : 'default' }}
            onClick={function() { if (hasNarrative) { setNarrativeExpanded(!narrativeExpanded); } }}
          />
          {hasNarrative && (
            <Collapse in={narrativeExpanded} timeout="auto" unmountOnExit>
              <Divider />
              <CardContent sx={{
                pt: 2,
                pb: 2,
                '& h2, & h3, & h4': { mt: 2, mb: 0.75, fontWeight: 600 },
                '& h2:first-of-type, & h3:first-of-type': { mt: 0 },
                '& p': { mt: 0, mb: 1.25, lineHeight: 1.65 },
                '& ul, & ol': { mt: 0, mb: 1.25, pl: 3 },
                '& li': { mb: 0.4, lineHeight: 1.55 },
                '& table': { width: '100%', borderCollapse: 'collapse', my: 1.5, fontSize: '0.875rem' },
                '& th, & td': { textAlign: 'left', px: 1.25, py: 0.75, borderBottom: '1px solid', borderColor: 'divider' },
                '& th': { fontWeight: 600, bgcolor: 'action.hover' }
              }}>
                <Box dangerouslySetInnerHTML={{ __html: narrativeHtml }} />
              </CardContent>
            </Collapse>
          )}
        </Card>
      )}

      {allEmpty && (
        <Typography variant="body1" sx={{ color: isDark ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.5)', textAlign: 'center', py: 4 }}>
          No sections with data to display. Switch to "All" to see every section.
        </Typography>
      )}

      {requiredSections.length > 0 && (
        <>
          {renderCategoryHeader('Required Sections')}
          {requiredSections.map(renderSectionCard)}
        </>
      )}

      {recommendedSections.length > 0 && (
        <>
          {renderCategoryHeader('Recommended Sections')}
          {recommendedSections.map(renderSectionCard)}
        </>
      )}

      {optionalSections.length > 0 && (
        <>
          {renderCategoryHeader('Optional Sections')}
          {optionalSections.map(renderSectionCard)}
        </>
      )}
    </Box>
  );
});

export default IpsContent;
