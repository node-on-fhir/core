import React, { useState, useLayoutEffect, useEffect, useMemo } from 'react';
import { Hello } from './Hello.jsx';

import { get, set } from 'lodash';

import { Session } from 'meteor/session';
import { Meteor } from 'meteor/meteor';

import { Helmet } from "react-helmet";

import {
  useNavigate,
  useLocation,
  matchPath,
  BrowserRouter as Router,
  Routes,
  Route,
  Outlet
} from "react-router-dom";

import { useTracker } from 'meteor/react-meteor-data';
import { Container, Box, CircularProgress, Alert, AlertTitle } from '@mui/material';

// import NotFound from './NotFound.jsx';
// import AppCanvas from './AppCanvas.jsx';
import Header from './Header.jsx';
import Footer from './Footer.jsx';
import SideDrawer from './SideDrawer';
// import SettingsPage from './SettingsPage';
// import ContextSlideOut from './ContextSlideOut';


import GettingStartedPage from './GettingStartedPage.jsx';
import DataOnrampingPage from './pages/DataOnrampingPage.jsx';
import MeteorBasic from './MeteorBasic.jsx';
import StaticPatientFileLoaderPage from './StaticPatientFileLoaderPage.jsx';

import SmartLauncher from './SmartLauncher.jsx';
import SmartLaunchDebugger from './SmartLaunchDebugger.jsx';
import SmartAppDebugger from './SmartAppDebugger.jsx';
import SmartSampleApp from './SmartSampleApp.jsx';
import BackendAuthPage from './BackendAuthPage.jsx';
import ThemingPage from './ThemingPage.jsx';

import CdsHooksDebugger from './CdsHooksDebugger.jsx';

import NoPatientSelectedCard from './components/NoPatientSelectedCard.jsx';
import AuthGuard from './guards/AuthGuard.jsx';
import AdminGuard from './guards/AdminGuard.jsx';
import PatientGuard from './guards/PatientGuard.jsx';
import DataGuard from './guards/DataGuard.jsx';
import AmbianceZone from './guards/AmbianceZone.jsx';
import ErrorBoundary from './ErrorBoundary.jsx';
import WelcomeDialog from './components/WelcomeDialog.jsx';
import OnrampingPage from './pages/OnrampingPage.jsx';
import SessionInspectorDialog from './SessionInspectorDialog.jsx';
import AnalyticsConsentBanner from './components/AnalyticsConsentBanner.jsx';
import { AnalyticsPageViews } from './components/AnalyticsPageViews.jsx';
import ContextSidebar from './ContextSidebar/ContextSidebar.jsx';
import AboutDialog from './AboutDialog.jsx';
import ThemeDialog from './ThemeDialog.jsx';
import AmbianceTuningHud from './theme/AmbianceTuningHud.jsx';
import AppSnackbar from './AppSnackbar.jsx';
import ExtensiblePage from './extensible/ExtensiblePage.jsx';
import ErrorPage from './extensible/ErrorPage.jsx';
import LoadingPage from './extensible/LoadingPage.jsx';
import { useOverridableComponent } from './hooks/useOverridableComponent.js';
import { defineDeprecatedGlobal } from '/imports/lib/defineDeprecatedGlobal.js';

import HomePage from './HomePage.jsx';
import ServerConfigurationPage from '../ui-vault-server/ServerConfigurationPage.jsx';
import UdapRegistrationPage from '../ui-vault-server/UdapRegistrationPage.jsx';
import OAuthClientsPage from '../ui-vault-server/OAuthClientsPage.jsx';
import OAuthPatientPickerPage from './OAuthPatientPickerPage.jsx';
import FhirBasePage from './pages/FhirBasePage.jsx';
import NotFoundPage from './extensible/NotFoundPage.jsx';
import WelcomePage from './extensible/WelcomePage.jsx';
import SwaggerPage from '../ui-vault-server/SwaggerPage.jsx';

// Business page components (overridable defaults — imports/ui/extensible/)
import AboutPage from './extensible/AboutPage.jsx';
import EulaPage from './extensible/EulaPage.jsx';
import PrivacyPage from './extensible/PrivacyPage.jsx';
import SupportPage from './extensible/SupportPage.jsx';
import TermsPage from './extensible/TermsPage.jsx';

// Account components (conditionally loaded)
import { LoginPage } from '../accounts/client/pages/LoginPage';
import { RegisterPage } from '../accounts/client/pages/RegisterPage';
import { ForgotPasswordPage } from '../accounts/client/pages/ForgotPasswordPage';
import { VerifyEmailPage } from '../accounts/client/pages/VerifyEmailPage';
import { ResetPasswordPage } from '../accounts/client/pages/ResetPasswordPage';
import { EnrollAccountPage } from '../accounts/client/pages/EnrollAccountPage';
import { TwoFactorSetupPage } from '../accounts/client/pages/TwoFactorSetupPage';

import PatientQuickChart from '../patient/PatientQuickChart.jsx';
import PatientChart from '../patient/PatientChart.jsx';
import EnhancedCarePlanDesigner from '../ui-fhir/carePlans/EnhancedCarePlanDesigner.jsx';


//===============================================================================================================
// Modules

import PatientsDirectory from '../ui-modules/PatientsDirectory.jsx';
import BiomarkerChartingPage from '../ui-modules/BiomarkerChartingPage.jsx';
import BiomarkerTrendline from '../ui-modules/BiomarkerTrendline.jsx';
import { InstrumentCard, InstrumentGrid, InstrumentColumnHeader } from '../ui-modules/InstrumentCard.jsx';
import { RangeBar } from '../ui-modules/RangeBar.jsx';
import { TrendChart } from '../ui-modules/TrendChart.jsx';
import { InstrumentChip } from '../ui-modules/InstrumentChip.jsx';
import { ProportionBar } from '../ui-modules/ProportionBar.jsx';
import { Redact } from '../ui-modules/Redact.jsx';
import { LabPanelInstrument, LabPanelInstrumentView } from '../ui-modules/LabPanelInstrument.jsx';
import { ClinicalPanelInstrument } from '../ui-modules/ClinicalPanelInstrument.jsx';
import LabPanels from '../lib/labPanelCore.js';
import { ObservationTrendInstrument } from '../ui-modules/ObservationTrendInstrument.jsx';
import { MedicationTimelineInstrument } from '../ui-modules/MedicationTimelineInstrument.jsx';
import { CbcInstrument } from '../ui-modules/CbcInstrument.jsx';
import { KeyImagesInstrument } from '../ui-modules/KeyImagesInstrument.jsx';
import { KaryotypeInstrument } from '../ui-modules/KaryotypeInstrument.jsx';
import { ImmunizationScheduleInstrument } from '../ui-modules/ImmunizationScheduleInstrument.jsx';
import InstrumentsGalleryPage from '../ui-modules/InstrumentsGalleryPage.jsx';

// DICOM Viewer
import StudyListPage from './DICOM/StudyListPage.jsx';
import UploadPage from './DICOM/UploadPage.jsx';
import DicomViewerPage from './DICOM/DicomViewerPage.jsx';
import { SimpleDicomViewport } from './DICOM/components/SimpleDicomViewport.jsx';
import { DicomTileViewport } from './DICOM/components/DicomTileViewport.jsx';

// External Content / iFrame
import ExternalContentPage from './ExternalContentPage.jsx';
import ExternalContentPanel from './ExternalContentPanel.jsx';

// Optional package imports would go here when packages are added

//===============================================================================================================
// WorkflowRegistry - Build-time workflow loading via Rspack plugin
// Barrel files are auto-generated by configs/rspack.workflowParser.js from configs/workflows.json
// See configs/workflows.json to enable/disable workflows, or use EXTRA_WORKFLOWS env var

import WorkflowRegistry from '/imports/lib/WorkflowRegistry.js';

// Import the generated loader - this is a static import that rspack can bundle
// The barrel file is generated at build time by rspack.workflowParser.js
import { registerWorkflows } from '@workflows/loader.js';

// Register all workflows at module initialization (before React renders)
registerWorkflows();

// Hook to reactively get workflow routes
// This allows components to re-render when workflows are registered
function useWorkflowRoutes() {
  const [workflowRoutes, setWorkflowRoutes] = useState(WorkflowRegistry.getRoutes());

  useEffect(() => {
    // Subscribe to WorkflowRegistry changes to update state when workflows register
    const unsubscribe = WorkflowRegistry.subscribe(() => {
      setWorkflowRoutes([...WorkflowRegistry.getRoutes()]);
    });

    return unsubscribe;
  }, []);

  return { workflowRoutes, isLoading: false };
}

//===============================================================================================================
// FHIR Page Components

import {
  ActivityDefinitionsPage,
  AllergyIntolerancesPage,
  ArtifactAssessmentsPage,
  BasicsPage,
  BundlesPage,
  CarePlanDesignerPage,
  CarePlanDetailPage,
  CareTeamsPage,
  CarePlansPage,
  ClaimsPage,
  CodeSystemsPage,
  CompositionsPage,
  ConditionsPage,
  ConsentsPage,
  DevicesPage,
  DocumentReferencesPage,
  EncountersPage,
  EpisodeOfCaresPage,
  EvidencesPage,
  GoalsPage,
  GuidanceResponsesPage,
  ImmunizationsPage,
  LibrariesPage,
  LocationsPage,
  MedicationsPage,
  MedicationRequestsPage,
  MedicationAdministrationsPage,
  MedicationStatementsPage,
  MolecularSequencesPage,
  SpecimensPage,
  NutritionOrdersPage,
  ObservationsPage,
  OperationOutcomesPage,
  PlanDefinitionsPage,
  ProceduresPage,
  QuestionnairesPage,
  QuestionnaireResponsesPage,
  ResearchStudiesPage,
  ResearchSubjectsPage,
  ServiceRequestsPage,
  TasksPage,
  ValueSetsPage,
  PractitionersPage,
  ListsPage,
  CommunicationsPage
} from '../ui-pages';

// ConsentsPage is now in ui-pages export
import DiagnosticReportsPage from '../ui-fhir/diagnosticReports/DiagnosticReportsPage';
import DiagnosticReportDetail from '../ui-fhir/diagnosticReports/DiagnosticReportDetail';
import BodyStructuresPage from '../ui-fhir/bodyStructures/BodyStructuresPage';
import BodyStructureDetail from '../ui-fhir/bodyStructures/BodyStructureDetail';
import ClinicalImpressionsPage from '../ui-fhir/clinicalImpressions/ClinicalImpressionsPage';
import ClinicalImpressionDetail from '../ui-fhir/clinicalImpressions/ClinicalImpressionDetail';
import RiskAssessmentsPage from '../ui-fhir/riskAssessments/RiskAssessmentsPage';
import RiskAssessmentDetail from '../ui-fhir/riskAssessments/RiskAssessmentDetail';
import ImagingStudiesPage from '../ui-fhir/imagingStudies/ImagingStudiesPage';
import ImagingStudyDetail from '../ui-fhir/imagingStudies/ImagingStudyDetail';
import ImagingStudyPreview from '../ui-fhir/imagingStudies/ImagingStudyPreview';
import { initializeCornerstone3D } from '/imports/startup/client/cornerstone-setup';
import AppointmentsPage from '../ui-fhir/appointments/AppointmentsPage';
import AppointmentDetail from '../ui-fhir/appointments/AppointmentDetail';
import SchedulesPage from '../ui-fhir/schedules/SchedulesPage';
import ScheduleDetail from '../ui-fhir/schedules/ScheduleDetail';
import PractitionerRolesPage from '../ui-fhir/practitionerRoles/PractitionerRolesPage';
import PractitionerRoleDetail from '../ui-fhir/practitionerRoles/PractitionerRoleDetail';
import MediasPage from '../ui-fhir/medias/MediasPage';
import MediaDetail from '../ui-fhir/medias/MediaDetail';
import MeasuresPage from '../ui-fhir/measures/MeasuresPage';
import MeasureDetail from '../ui-fhir/measures/MeasureDetail';
import MeasureReportsPage from '../ui-fhir/measureReports/MeasureReportsPage';
import MeasureReportDetail from '../ui-fhir/measureReports/MeasureReportDetail';
import MessageHeadersPage from '../ui-fhir/messageHeaders/MessageHeadersPage';
import MessageHeaderDetail from '../ui-fhir/messageHeaders/MessageHeaderDetail';
import SupplyDeliveriesPage from '../ui-fhir/supplyDeliveries/SupplyDeliveriesPage';
import SupplyRequestsPage from '../ui-fhir/supplyRequests/SupplyRequestsPage';
import EndpointsPage from '../ui-fhir/endpoints/EndpointsPage';
import EndpointDetail from '../ui-fhir/endpoints/EndpointDetail';
import OrganizationsPage from '../ui-fhir/organizations/OrganizationsPage';
import OrganizationDetail from '../ui-fhir/organizations/OrganizationDetail';
import HealthcareServicesPage from '../ui-fhir/healthcareServices/HealthcareServicesPage';
import HealthcareServiceDetail from '../ui-fhir/healthcareServices/HealthcareServiceDetail';
import InsurancePlansPage from '../ui-fhir/insurancePlans/InsurancePlansPage';
import InsurancePlanDetail from '../ui-fhir/insurancePlans/InsurancePlanDetail';
import GroupsPage from '../ui-fhir/groups/GroupsPage';
import GroupDetail from '../ui-fhir/groups/GroupDetail';

import {
  ActivityDefinitionDetail,
  AllergyIntoleranceDetail,
  ArtifactAssessmentDetail,
  BasicDetail,
  BundleDetail,
  CarePlanDetail,
  CareTeamDetail,
  ClaimDetail,
  CodeSystemDetail,
  CommunicationDetail,
  CompositionDetail,
  ConditionDetail,
  ConsentDetail,
  DeviceDetail,
  DocumentReferenceDetail,
  EncounterDetail,
  EpisodeOfCareDetail,
  EvidenceDetail,
  GoalDetail,
  GuidanceResponseDetail,
  ImmunizationDetail,
  LibraryDetail,
  ListDetail,
  LocationDetail,
  MedicationAdministrationDetail,
  MedicationRequestDetail,
  MedicationDetail,
  MedicationStatementDetail,
  MolecularSequenceDetail,
  SpecimenDetail,
  NutritionOrderDetail,
  ObservationDetail,
  OperationOutcomeDetail,
  PatientDetail,
  PlanDefinitionDetail,
  PractitionerDetail,
  ProcedureDetail,
  QuestionnaireResponseDetail,
  QuestionnaireDetail,
  ResearchStudyDetail,
  ResearchSubjectDetail,
  ServiceRequestDetail,
  TaskDetail,
  ValueSetDetail
} from '../ui-details';

// ConsentDetail is now in ui-details export
// TODO: Create these detail components
// import MediaDetail from '../ui-fhir/medias/MediaDetail';
import SupplyDeliveryDetail from '../ui-fhir/supplyDeliveries/SupplyDeliveryDetail';
import SupplyRequestDetail from '../ui-fhir/supplyRequests/SupplyRequestDetail';

import NutritionIntakesPage from '../ui-fhir/nutritionIntakes/NutritionIntakesPage';
import NutritionIntakeDetail from '../ui-fhir/nutritionIntakes/NutritionIntakeDetail';

import NutritionProductsPage from '../ui-fhir/nutritionProducts/NutritionProductsPage';
import NutritionProductDetail from '../ui-fhir/nutritionProducts/NutritionProductDetail';

import AuditEventsPage from '../ui-fhir/auditEvents/AuditEventsPage';
import AuditEventDetail from '../ui-fhir/auditEvents/AuditEventDetail';

import SubstancesPage from '../ui-fhir/substances/SubstancesPage';
import SubstanceDetail from '../ui-fhir/substances/SubstanceDetail';


//===============================================================================================================
// PACIO Pages

import MyProfilePage from './pages/MyProfilePage.jsx';
import FhirResourcesDashboard from './FhirResourcesDashboard.jsx';
import FhirResourcesIndex from './FhirResourcesIndex.jsx';

//===============================================================================================================


//===============================================================================================================
// Theming

import { useTheme as useMuiTheme } from '@mui/material/styles';


//===============================================================================================================
// FHIR UI Components
// 
// Now using centralized virtual indexes for better organization and cross-resource patterns

import '../ui-tables';  // Auto-registers all Tables on Meteor.Tables

//===============================================================================================================
// Data Cursors

import { ActivityDefinitions } from '../lib/schemas/SimpleSchemas/ActivityDefinitions';
import { AllergyIntolerances } from '../lib/schemas/SimpleSchemas/AllergyIntolerances';
import { ArtifactAssessments } from '../lib/schemas/SimpleSchemas/ArtifactAssessments';
import { AuditEvents } from '../lib/schemas/SimpleSchemas/AuditEvents';
import { BodyStructures } from '../lib/schemas/SimpleSchemas/BodyStructures';
import { Bundles } from '../lib/schemas/SimpleSchemas/Bundles';
import { ClinicalImpressions } from '../lib/schemas/SimpleSchemas/ClinicalImpressions';
import { CarePlans } from '../lib/schemas/SimpleSchemas/CarePlans';
import { CareTeams } from '../lib/schemas/SimpleSchemas/CareTeams';
import { Conditions } from '../lib/schemas/SimpleSchemas/Conditions';
import { Claims } from '../lib/schemas/SimpleSchemas/Claims';
import { CodeSystems } from '../lib/schemas/SimpleSchemas/CodeSystems';
import { Communications } from '../lib/schemas/SimpleSchemas/Communications';
import { CommunicationRequests } from '../lib/schemas/SimpleSchemas/CommunicationRequests';
import { Compositions } from '../lib/schemas/SimpleSchemas/Compositions';
import { ConceptMaps } from '../lib/schemas/SimpleSchemas/ConceptMaps';
import { Devices } from '../lib/schemas/SimpleSchemas/Devices';
import { DiagnosticReports } from '../lib/schemas/SimpleSchemas/DiagnosticReports';
import { DocumentReferences } from '../lib/schemas/SimpleSchemas/DocumentReferences';
import { Encounters } from '../lib/schemas/SimpleSchemas/Encounters';
import { EpisodeOfCares } from '../lib/schemas/SimpleSchemas/EpisodeOfCares';
import { Evidences } from '../lib/schemas/SimpleSchemas/Evidences';
import { Endpoints } from '../lib/schemas/SimpleSchemas/Endpoints';
import { ExplanationOfBenefits } from '../lib/schemas/SimpleSchemas/ExplanationOfBenefits';
import { FamilyMemberHistories } from '../lib/schemas/SimpleSchemas/FamilyMemberHistories';
import { Goals } from '../lib/schemas/SimpleSchemas/Goals';
import { Groups } from '../lib/schemas/SimpleSchemas/Groups';
import { GuidanceResponses } from '../lib/schemas/SimpleSchemas/GuidanceResponses';
import { Immunizations } from '../lib/schemas/SimpleSchemas/Immunizations';
import { ImagingStudies } from '../lib/schemas/SimpleSchemas/ImagingStudies';
import { Libraries } from '../lib/schemas/SimpleSchemas/Libraries';
import { Lists } from '../lib/schemas/SimpleSchemas/Lists';
import { Locations } from '../lib/schemas/SimpleSchemas/Locations';
import { Medications } from '../lib/schemas/SimpleSchemas/Medications';
import { MedicationAdministrations } from '../lib/schemas/SimpleSchemas/MedicationAdministrations';
import { MedicationRequests } from '../lib/schemas/SimpleSchemas/MedicationRequests';
import { MedicationStatements } from '../lib/schemas/SimpleSchemas/MedicationStatements';
import { Measures } from '../lib/schemas/SimpleSchemas/Measures';
import { MeasureReports } from '../lib/schemas/SimpleSchemas/MeasureReports';
import { MolecularSequences } from '../lib/schemas/SimpleSchemas/MolecularSequences';
import { MessageHeaders } from '../lib/schemas/SimpleSchemas/MessageHeaders';
import { Organizations } from '../lib/schemas/SimpleSchemas/Organizations';
import { HealthcareServices } from '../lib/schemas/SimpleSchemas/HealthcareServices';
import { InsurancePlans } from '../lib/schemas/SimpleSchemas/InsurancePlans';
import { Observations } from '../lib/schemas/SimpleSchemas/Observations';
import { OperationOutcomes } from '../lib/schemas/SimpleSchemas/OperationOutcomes';
import { Patients } from '../lib/schemas/SimpleSchemas/Patients';
import { PlanDefinitions } from '../lib/schemas/SimpleSchemas/PlanDefinitions';
import { Practitioners } from '../lib/schemas/SimpleSchemas/Practitioners';
import { Procedures } from '../lib/schemas/SimpleSchemas/Procedures';
import { Questionnaires } from '../lib/schemas/SimpleSchemas/Questionnaires';
import { QuestionnaireResponses } from '../lib/schemas/SimpleSchemas/QuestionnaireResponses';
import { NutritionOrders } from '../lib/schemas/SimpleSchemas/NutritionOrders';
import { ResearchStudies } from '../lib/schemas/SimpleSchemas/ResearchStudies';
import { ResearchSubjects } from '../lib/schemas/SimpleSchemas/ResearchSubjects';
import { ServiceRequests } from '../lib/schemas/SimpleSchemas/ServiceRequests';
import { StructureDefinitions } from '../lib/schemas/SimpleSchemas/StructureDefinitions';
import { Specimens } from '../lib/schemas/SimpleSchemas/Specimens';
import { Tasks } from '../lib/schemas/SimpleSchemas/Tasks';
import { ValueSets } from '../lib/schemas/SimpleSchemas/ValueSets';

import PatientSearchDialog from '../components/PatientSearchDialog.jsx';
import ShareModalDialog from '../components/ShareModalDialog.jsx';
import PatientCard from '../patient/PatientCard.jsx'
import SpecimensTable from '../ui-fhir/specimens/SpecimensTable';
import { FhirUtilities } from '../lib/FhirUtilities.js'
import { FhirDehydrator } from '../lib/FhirDehydrator.js'
import { DynamicFhirDetail, getDynamicFhirComponent } from '../lib/DynamicFhirDetail.js'
import { DynamicFhirViews, getDynamicFhirViewComponent } from '../lib/DynamicFhirViews.js'
import { LayoutHelpers } from '../lib/LayoutHelpers.js'
import { DynamicSpacer } from './DynamicSpacer'
import MedicalRecordImporter from '../lib/MedicalRecordImporter.js'
import { HipaaLogger } from '../lib/HipaaLogger.js'


Meteor.Collections = {
  ActivityDefinitions,
  AllergyIntolerances,
  ArtifactAssessments,
  AuditEvents,
  Bundles,
  BodyStructures,
  CarePlans,
  CareTeams,
  Claims,
  ClinicalImpressions,
  CodeSystems,
  ConceptMaps,
  Conditions,
  Communications,
  CommunicationRequests,
  Compositions,
  Devices,
  DiagnosticReports,
  DocumentReferences,
  Encounters,
  EpisodeOfCares,
  Evidences,
  Endpoints,
  ExplanationOfBenefits,
  FamilyMemberHistories,
  Goals,
  Groups,
  GuidanceResponses,
  Immunizations,
  Libraries,
  Lists,
  Locations,
  Medications,
  MedicationAdministrations,
  MedicationRequests,
  MedicationStatements,
  MessageHeaders,
  Measures,
  MeasureReports,
  MolecularSequences,
  NutritionOrders,
  Organizations,
  HealthcareServices,
  InsurancePlans,
  Observations,
  OperationOutcomes,
  Patients,
  PlanDefinitions,
  Practitioners,
  Procedures,
  Questionnaires,
  QuestionnaireResponses,
  ResearchStudies,
  ResearchSubjects,
  StructureDefinitions,
  ServiceRequests,
  Specimens,
  Tasks,
  ValueSets
}
Meteor.FhirUtilities = FhirUtilities;
Meteor.SpecimensTable = SpecimensTable;
Meteor.FhirDehydrator = FhirDehydrator;
Meteor.LayoutHelpers = LayoutHelpers;
Meteor.DynamicSpacer = DynamicSpacer;
// Legacy component globals: still readable by packages (extensions/timelines
// et al) but access now fires a warn-once deprecation. NoDataWrapper resolves
// to DataGuard and NotSignedInWrapper to AuthGuard (guard/page split — see
// extensions/API.md).
defineDeprecatedGlobal(Meteor, 'NoDataWrapper', DataGuard,
  '[Deprecation] Meteor.NoDataWrapper is deprecated — it now resolves to DataGuard (imports/ui/guards/DataGuard.jsx); override its card via components: { NoDataPage: ... }.');
Meteor.NotFoundPage = NotFoundPage;
defineDeprecatedGlobal(Meteor, 'NotSignedInWrapper', AuthGuard,
  '[Deprecation] Meteor.NotSignedInWrapper is deprecated — it now resolves to AuthGuard (imports/ui/guards/AuthGuard.jsx); override its page via components: { NoAuthorizationPage: ... }.');
Meteor.MedicalRecordImporter = MedicalRecordImporter;
Meteor.PatientCard = PatientCard;
Meteor.BiomarkerTrendline = BiomarkerTrendline;
// Inline Instruments — clinical entry cards + primitives for streams like
// /patient-chart and /chronicle (design: workzone/design_handoff_inline_instruments).
// One namespace object; extensions consume at render time
// (Meteor.InlineInstruments?.CbcInstrument), never at module scope.
Meteor.InlineInstruments = {
  InstrumentCard,
  InstrumentGrid,
  InstrumentColumnHeader,
  RangeBar,
  TrendChart,
  InstrumentChip,
  ProportionBar,
  Redact,
  LabPanelInstrument,
  LabPanelInstrumentView,
  // Clinical panels (metabolic, lipid, blood count, vitals, any report):
  // the card, and the pure logic that names panels and builds their rows.
  ClinicalPanelInstrument,
  LabPanels,
  ObservationTrendInstrument,
  MedicationTimelineInstrument,
  CbcInstrument,
  KeyImagesInstrument,
  KaryotypeInstrument,
  ImmunizationScheduleInstrument
};
Meteor.PatientSearchDialog = PatientSearchDialog;
Meteor.ShareModalDialog = ShareModalDialog;
Meteor.NoPatientSelectedCard = NoPatientSelectedCard;
Meteor.HipaaLogger = HipaaLogger;
Meteor.DynamicFhirDetail = DynamicFhirDetail;
Meteor.getDynamicFhirComponent = getDynamicFhirComponent;
Meteor.DynamicFhirViews = DynamicFhirViews;
Meteor.getDynamicFhirViewComponent = getDynamicFhirViewComponent;
Meteor.React = React;

// Cornerstone3D viewer facade — granular viewer placement for workflow
// packages and extensions (which can't import /imports paths directly).
// Viewport is self-suspending (lazy chunk + Suspense included); pass
// { dicomUrls: [...] } (blob or same-origin URLs), { dicomUrl }, or
// { dicomData: base64 }. ImagingStudyPreview handles the authenticated
// GridFS fetch for a whole ImagingStudy (viewerOnly to skip the text
// summary). initializeCornerstone3D is idempotent and settings-gated
// (settings.public.modules.DicomViewer.enabled).
const SimpleDicomViewportLazy = React.lazy(function() {
  return import('/imports/ui/DICOM/components/SimpleDicomViewport');
});
function CornerstoneViewport(props) {
  return (
    <React.Suspense fallback={
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '200px' }} />
    }>
      <SimpleDicomViewportLazy {...props} />
    </React.Suspense>
  );
}
Meteor.Cornerstone = {
  Viewport: CornerstoneViewport,
  SimpleDicomViewport: SimpleDicomViewportLazy,
  ImagingStudyPreview: ImagingStudyPreview,
  initializeCornerstone3D: initializeCornerstone3D
};

// Cornerstone3D viewer surface for workflow packages/extensions (e.g. the
// @orbital/chronicle Medical Imaging panel). Exposing the component keeps the
// heavy Cornerstone chunk in the host bundle instead of each extension bundle;
// SimpleDicomViewport self-initializes Cornerstone3D and is settings-gated via
// settings.public.modules.DicomViewer.
Meteor.Cornerstone3D = {
  SimpleDicomViewport: SimpleDicomViewport,
  DicomTileViewport: DicomTileViewport
};



window.Collections = {
  ActivityDefinitions,
  AllergyIntolerances,
  ArtifactAssessments,
  AuditEvents,
  Bundles,
  BodyStructures,
  CarePlans,
  CareTeams,
  Claims,
  CodeSystems,
  ConceptMaps,
  Conditions,
  Communications,
  CommunicationRequests,
  Compositions,
  Devices,
  DiagnosticReports,
  DocumentReferences,
  Encounters,
  EpisodeOfCares,
  Evidences,
  Endpoints,
  FamilyMemberHistories,
  Goals,
  Groups,
  GuidanceResponses,
  Immunizations,
  ImagingStudies,
  Lists,
  Locations,
  Libraries,
  Medications,
  MedicationAdministrations,
  MedicationRequests,
  MedicationStatements,
  MessageHeaders,
  Measures,
  MeasureReports,
  MolecularSequences,
  NutritionOrders,
  Organizations,
  HealthcareServices,
  InsurancePlans,
  Observations,
  OperationOutcomes,
  Patients,
  PlanDefinitions,
  Practitioners,
  Procedures,
  Questionnaires,
  QuestionnaireResponses,
  ResearchStudies,
  ResearchSubjects,
  StructureDefinitions,
  ServiceRequests,
  Specimens,
  Tasks,
  ValueSets,
  FhirDehydrator
}

window.FhirUtilities = FhirUtilities;
window.HipaaLogger = HipaaLogger;

// Make AuditEvents directly accessible in console
window.AuditEvents = AuditEvents;

// SECURITY TODO:  maybe best to put a guard around this 
// debug only?  or maybe only in development mode?
window.Session = Session;

window.React = React;

// Export React Router hooks for packages to use shared Router context
import * as ReactRouterDOM from 'react-router-dom';
window.ReactRouter = ReactRouterDOM;

//===============================================================================================================
// Router History

import { createBrowserHistory } from 'history';
export const history = createBrowserHistory();
import { NavigationProvider, useNavigation } from './NavigationContext';
import { LiveRegionProvider } from './a11y/LiveRegionProvider.jsx';
import { SkipLink } from './a11y/SkipLink.jsx';

//===============================================================================================================
// FHIR Module Config Helpers

// Helper to read FHIR module config (supports both boolean and object format)
// Boolean: "AllergyIntolerances": true
// Object:  "Observations": { "enabled": true, "requireAuth": false }
function getFhirModuleConfig(moduleKey) {
  const moduleValue = get(Meteor, 'settings.public.modules.fhir.' + moduleKey);
  const globalRequireAuth = get(Meteor, 'settings.public.modules.fhir.requireAuth', false);

  if (!moduleValue) {
    return { enabled: false, requireAuth: globalRequireAuth };
  }

  if (typeof moduleValue === 'object' && moduleValue !== null) {
    return {
      enabled: get(moduleValue, 'enabled', true),
      requireAuth: 'requireAuth' in moduleValue ? moduleValue.requireAuth : globalRequireAuth
    };
  }

  // moduleValue is truthy (boolean true, or other truthy primitive)
  return { enabled: true, requireAuth: globalRequireAuth };
}

//===============================================================================================================
// Static Routes



let dynamicRoutes = [
  {
    path: "/welcome-to-node-on-fhir",
    element: <ExtensiblePage name="WelcomePage" DefaultComponent={WelcomePage} />
  }, {
    path: "/home",
    element: <HomePage />
  }, {
    path: "/index",
    element: <HomePage />,
    requireAuth: true
  }, {
    path: "/getting-started",
    element: <GettingStartedPage />
  }, {
    path: "/getting-started-checklist",
    element: <GettingStartedPage />
  }, {
    path: "/data-onramping",
    element: <DataOnrampingPage />
  }, {
    path: "/static-files",
    element: <StaticPatientFileLoaderPage />
  }, {
    path: "/smart-launcher",
    element: <SmartLauncher />
  }, {
    path: "/smart-launcher-debugger",
    element: <SmartLaunchDebugger />,
    requireAdmin: true
  }, {
    path: "/smart-sample-app",
    element: <SmartSampleApp />
  }, {
    path: "/smart-app-debugger",
    element: <SmartAppDebugger />,
    requireAdmin: true
  }, {
    path: "/backend-auth",
    element: <BackendAuthPage />,
    requireAdmin: true
  }, {
    path: "/theming",
    element: <ThemingPage />
  }, {
    path: "/cds-hooks-debugger",
    element: <CdsHooksDebugger />,
    requireAdmin: true
  }, {
    path: "/patient-quickchart",
    element: <PatientQuickChart />,
    requirePatient: true
  }, {
    path: "/server-configuration",
    element: <ServerConfigurationPage />,
    requireAdmin: true
  }, {
    path: "/udap-registration",
    element: <UdapRegistrationPage />,
    requireAdmin: true
  }, {
    path: "/oauth-clients",
    element: <OAuthClientsPage />,
    requireAuth: true
  }, {
    path: "/oauth-patient-picker",
    element: <OAuthPatientPickerPage />
  }, {
    path: "/patient-chart",
    element: <ExtensiblePage name="PatientChartPage" DefaultComponent={PatientChart} />,
    requireAuth: true,
    requirePatient: true,
    enableAmbiance: true,
    defaultSurface: "flat"
  }, {
    path: "/patient-dashboard",
    element: <PatientChart />,
    enableAmbiance: true,
    defaultSurface: "flat"
  }, {
    path: "/biomarkers-charting",
    element: <BiomarkerChartingPage />,
    requireAuth: true
  }, {
    path: "/inline-instruments",
    element: <InstrumentsGalleryPage />
  }, {
    path: "/fhir-resources-index",
    element: <FhirResourcesDashboard />,
    requireAuth: true
  }, {
    path: "/fhir-resources-dashboard",
    element: <FhirResourcesIndex />,
    requireAuth: true
  }, {
    path: "/fhir",
    element: <FhirBasePage />
  }, {
    path: "/baseR4",
    element: <FhirBasePage />
  }, {
    path: "/swagger",
    element: <SwaggerPage />
  }
]

// Push FHIR routes with requireAuth from settings
// forceEnabled: for always-on routes (Tasks, Practitioners, etc.) that should be present
//               even when not explicitly configured in settings
function pushFhirRoutes(moduleKey, routes, forceEnabled) {
  const config = getFhirModuleConfig(moduleKey);
  if (!config.enabled && !forceEnabled) return;

  routes.forEach(function(route) {
    dynamicRoutes.push({
      path: route.path,
      element: route.element,
      requireAuth: route.requireAuth !== undefined ? route.requireAuth : config.requireAuth
    });
  });
}

// External Content / iFrame route
if(get(Meteor, 'settings.public.iframe.enabled', false)){
  dynamicRoutes.push({
    path: "/external-content",
    element: <ExternalContentPage />
  });
}

// Business/Legal page routes
if(get(Meteor, 'settings.public.businessPages.privacy.enabled')){
  dynamicRoutes.push({
    path: "/privacy",
    element: <ExtensiblePage name="PrivacyPage" DefaultComponent={PrivacyPage} />
  })
}
if(get(Meteor, 'settings.public.businessPages.terms.enabled')){
  dynamicRoutes.push({
    path: "/terms",
    element: <ExtensiblePage name="TermsPage" DefaultComponent={TermsPage} />
  })
  // Also support the legacy route
  dynamicRoutes.push({
    path: "/terms-and-conditions",
    element: <ExtensiblePage name="TermsPage" DefaultComponent={TermsPage} />
  })
}
if(get(Meteor, 'settings.public.businessPages.eula.enabled')){
  dynamicRoutes.push({
    path: "/eula",
    element: <ExtensiblePage name="EulaPage" DefaultComponent={EulaPage} />
  })
}
if(get(Meteor, 'settings.public.businessPages.support.enabled')){
  dynamicRoutes.push({
    path: "/support",
    element: <ExtensiblePage name="SupportPage" DefaultComponent={SupportPage} />
  })
}
if(get(Meteor, 'settings.public.businessPages.about.enabled')){
  dynamicRoutes.push({
    path: "/about",
    element: <ExtensiblePage name="AboutPage" DefaultComponent={AboutPage} />
  })
}



// Account routes
if(get(Meteor, 'settings.public.modules.accounts.enabled', true)){
  dynamicRoutes.push({
    path: "/login",
    element: <LoginPage />
  });
  dynamicRoutes.push({
    path: "/signin",
    element: <LoginPage />
  });
  dynamicRoutes.push({
    path: "/sign-in",
    element: <LoginPage />
  });
  dynamicRoutes.push({
    path: "/register", 
    element: <RegisterPage />
  });
  dynamicRoutes.push({
    path: "/signup",
    element: <RegisterPage />
  });
  dynamicRoutes.push({
    path: "/forgot-password",
    element: <ForgotPasswordPage />
  });
  dynamicRoutes.push({
    path: "/verify-email/:token",
    element: <VerifyEmailPage />
  });
  dynamicRoutes.push({
    path: "/reset-password/:token",
    element: <ResetPasswordPage />
  });
  dynamicRoutes.push({
    path: "/enroll-account/:token",
    element: <EnrollAccountPage />
  });
  dynamicRoutes.push({
    path: "/security/two-factor",
    element: <AuthGuard><TwoFactorSetupPage /></AuthGuard>
  });
}

if(get(Meteor, 'settings.public.modules.PatientDirectory')){
  dynamicRoutes.push({
    path: "/patient-directory",
    element: <PatientsDirectory />,
    requireAuth: true
  })
}
if(get(Meteor, 'settings.public.modules.Theming')){
  dynamicRoutes.push({
    path: "/theming",
    element: <ThemingPage />
  })
}

// DICOM Viewer routes
if(get(Meteor, 'settings.public.modules.DicomViewer')){
  dynamicRoutes.push({
    path: "/dicom/studies",
    element: <AuthGuard><StudyListPage /></AuthGuard>
  })
  dynamicRoutes.push({
    path: "/dicom/upload",
    element: <AuthGuard><UploadPage /></AuthGuard>
  })
  // Single file viewing mode (no studyId, uses ?file= query param)
  dynamicRoutes.push({
    path: "/dicom/viewer",
    element: <AuthGuard><DicomViewerPage /></AuthGuard>
  })
  // Study viewing mode (with studyId path param)
  dynamicRoutes.push({
    path: "/dicom/viewer/:studyId",
    element: <AuthGuard><DicomViewerPage /></AuthGuard>
  })
}

// Optional package routes would be registered here dynamically when packages are added









// FHIR Resource Routes
// Uses pushFhirRoutes() to automatically apply requireAuth from settings.public.modules.fhir
// Supports: global "requireAuth": true on fhir object, or per-resource { "enabled": true, "requireAuth": false }

pushFhirRoutes('ActivityDefinitions', [
  { path: "/activity-definitions", element: <ActivityDefinitionsPage /> },
  { path: "/activity-definitions/new", element: <ActivityDefinitionDetail /> },
  { path: "/activity-definitions/:id", element: <ActivityDefinitionDetail /> }
]);
pushFhirRoutes('AllergyIntolerances', [
  { path: "/allergy-intolerances", element: <AllergyIntolerancesPage /> },
  { path: "/allergy-intolerances/new", element: <AllergyIntoleranceDetail /> },
  { path: "/allergy-intolerances/:id", element: <AllergyIntoleranceDetail /> }
]);
pushFhirRoutes('Appointments', [
  { path: "/appointments", element: <AppointmentsPage /> },
  { path: "/appointments/new", element: <AppointmentDetail /> },
  { path: "/appointments/:id", element: <AppointmentDetail /> }
]);
pushFhirRoutes('ArtifactAssessments', [
  { path: "/artifact-assessments", element: <ArtifactAssessmentsPage /> }
]);
pushFhirRoutes('AuditEvents', [
  { path: "/audit-events", element: <AuditEventsPage /> },
  { path: "/audit-events/new", element: <AuditEventDetail /> },
  { path: "/audit-events/:id", element: <AuditEventDetail /> }
]);
pushFhirRoutes('BodyStructures', [
  { path: "/body-structures", element: <BodyStructuresPage /> },
  { path: "/body-structures/new", element: <BodyStructureDetail /> },
  { path: "/body-structures/:id", element: <BodyStructureDetail /> }
]);
pushFhirRoutes('Bundles', [
  { path: "/bundles", element: <BundlesPage /> }
]);
pushFhirRoutes('CarePlans', [
  { path: "/careplans", element: <CarePlansPage /> },
  { path: "/care-plans", element: <CarePlansPage /> },
  { path: "/careplans/new", element: <CarePlanDetail /> },
  { path: "/careplans/:id", element: <CarePlanDetail /> },
  { path: "/care-plan-designer", element: <EnhancedCarePlanDesigner />, requireAuth: true }
]);
pushFhirRoutes('CareTeams', [
  { path: "/care-teams", element: <CareTeamsPage /> },
  { path: "/care-teams/new", element: <CareTeamDetail /> },
  { path: "/care-teams/:id", element: <CareTeamDetail /> }
]);
pushFhirRoutes('Claims', [
  { path: "/claims", element: <ClaimsPage /> }
]);
pushFhirRoutes('ClinicalImpressions', [
  { path: "/clinical-impressions", element: <ClinicalImpressionsPage /> },
  { path: "/clinical-impressions/new", element: <ClinicalImpressionDetail /> },
  { path: "/clinical-impressions/:id", element: <ClinicalImpressionDetail /> }
]);
pushFhirRoutes('CodeSystems', [
  { path: "/code-systems", element: <CodeSystemsPage /> }
]);
pushFhirRoutes('Compositions', [
  { path: "/compositions", element: <CompositionsPage /> },
  { path: "/compositions/new", element: <CompositionDetail /> },
  { path: "/compositions/:id", element: <CompositionDetail /> }
]);
pushFhirRoutes('Conditions', [
  { path: "/conditions", element: <ConditionsPage /> },
  { path: "/conditions/new", element: <ConditionDetail /> },
  { path: "/conditions/:id", element: <ConditionDetail /> }
]);
pushFhirRoutes('Consents', [
  { path: "/consents", element: <ConsentsPage /> },
  { path: "/consents/new", element: <ConsentDetail /> },
  { path: "/consents/:id", element: <ConsentDetail /> }
]);
pushFhirRoutes('Devices', [
  { path: "/devices", element: <DevicesPage /> },
  { path: "/devices/new", element: <DeviceDetail /> },
  { path: "/devices/:id", element: <DeviceDetail /> }
]);
pushFhirRoutes('DiagnosticReports', [
  { path: "/diagnostic-reports", element: <DiagnosticReportsPage /> },
  { path: "/diagnostic-reports/new", element: <DiagnosticReportDetail /> },
  { path: "/diagnostic-reports/:id", element: <DiagnosticReportDetail /> }
]);
pushFhirRoutes('DocumentReferences', [
  { path: "/document-references", element: <DocumentReferencesPage /> },
  { path: "/document-references/new", element: <DocumentReferenceDetail /> },
  { path: "/document-references/:id", element: <DocumentReferenceDetail /> }
]);
pushFhirRoutes('Encounters', [
  { path: "/encounters", element: <EncountersPage /> },
  { path: "/encounters/new", element: <EncounterDetail /> },
  { path: "/encounters/:id", element: <EncounterDetail /> }
]);
pushFhirRoutes('EpisodeOfCares', [
  { path: "/episode-of-cares", element: <EpisodeOfCaresPage /> },
  { path: "/episode-of-cares/new", element: <EpisodeOfCareDetail /> },
  { path: "/episode-of-cares/:id", element: <EpisodeOfCareDetail /> }
]);
pushFhirRoutes('Endpoints', [
  { path: "/endpoints", element: <EndpointsPage /> },
  { path: "/endpoints/new", element: <EndpointDetail /> },
  { path: "/endpoints/:id", element: <EndpointDetail /> }
]);
pushFhirRoutes('Evidences', [
  { path: "/evidences", element: <EvidencesPage /> }
]);
pushFhirRoutes('Goals', [
  { path: "/goals", element: <GoalsPage /> },
  { path: "/goals/new", element: <GoalDetail /> },
  { path: "/goals/:id", element: <GoalDetail /> }
]);
pushFhirRoutes('Groups', [
  { path: "/groups", element: <GroupsPage /> },
  { path: "/groups/new", element: <GroupDetail /> },
  { path: "/groups/:id", element: <GroupDetail /> }
]);
pushFhirRoutes('GuidanceResponses', [
  { path: "/guidance-responses", element: <GuidanceResponsesPage /> }
]);
pushFhirRoutes('ImagingStudies', [
  { path: "/imaging-studies", element: <ImagingStudiesPage /> },
  { path: "/imaging-studies/new", element: <ImagingStudyDetail /> },
  { path: "/imaging-studies/:id", element: <ImagingStudyDetail /> }
]);
pushFhirRoutes('Immunizations', [
  { path: "/immunizations", element: <ImmunizationsPage /> },
  { path: "/immunizations/new", element: <ImmunizationDetail /> },
  { path: "/immunizations/:id", element: <ImmunizationDetail /> }
]);
pushFhirRoutes('Libraries', [
  { path: "/libraries", element: <LibrariesPage /> }
]);
pushFhirRoutes('Locations', [
  { path: "/locations", element: <LocationsPage /> },
  { path: "/locations/new", element: <LocationDetail /> },
  { path: "/locations/:id", element: <LocationDetail /> }
]);
pushFhirRoutes('Measures', [
  { path: "/measures", element: <MeasuresPage /> },
  { path: "/measures/new", element: <MeasureDetail /> },
  { path: "/measures/:id", element: <MeasureDetail /> }
]);
pushFhirRoutes('MeasureReports', [
  { path: "/measure-reports", element: <MeasureReportsPage /> },
  { path: "/measure-reports/new", element: <MeasureReportDetail /> },
  { path: "/measure-reports/:id", element: <MeasureReportDetail /> }
]);
pushFhirRoutes('Medias', [
  { path: "/medias", element: <MediasPage /> },
  { path: "/medias/new", element: <MediaDetail /> },
  { path: "/medias/:id", element: <MediaDetail /> }
]);
pushFhirRoutes('Medications', [
  { path: "/medications", element: <MedicationsPage /> },
  { path: "/medications/new", element: <MedicationDetail /> },
  { path: "/medications/:id", element: <MedicationDetail /> }
]);
pushFhirRoutes('MedicationAdministrations', [
  { path: "/medication-administrations", element: <MedicationAdministrationsPage /> },
  { path: "/medication-administrations/new", element: <MedicationAdministrationDetail /> },
  { path: "/medication-administrations/:id", element: <MedicationAdministrationDetail /> }
]);
pushFhirRoutes('MedicationRequests', [
  { path: "/medication-requests", element: <MedicationRequestsPage /> },
  { path: "/medication-requests/new", element: <MedicationRequestDetail /> },
  { path: "/medication-requests/:id", element: <MedicationRequestDetail /> }
]);
pushFhirRoutes('MedicationStatements', [
  { path: "/medication-statements", element: <MedicationStatementsPage /> }
]);
pushFhirRoutes('MolecularSequences', [
  { path: "/molecular-sequences", element: <MolecularSequencesPage /> },
  { path: "/molecular-sequences/new", element: <MolecularSequenceDetail /> },
  { path: "/molecular-sequences/:id", element: <MolecularSequenceDetail /> }
]);
pushFhirRoutes('Specimens', [
  { path: "/specimens", element: <SpecimensPage /> },
  { path: "/specimens/new", element: <SpecimenDetail /> },
  { path: "/specimens/:id", element: <SpecimenDetail /> }
]);
pushFhirRoutes('MessageHeaders', [
  { path: "/message-headers", element: <MessageHeadersPage /> },
  { path: "/message-headers/new", element: <MessageHeaderDetail /> },
  { path: "/message-headers/:id", element: <MessageHeaderDetail /> }
]);
pushFhirRoutes('NutritionIntakes', [
  { path: "/nutrition-intakes", element: <NutritionIntakesPage /> },
  { path: "/nutrition-intakes/new", element: <NutritionIntakeDetail /> },
  { path: "/nutrition-intakes/:id", element: <NutritionIntakeDetail /> }
]);
pushFhirRoutes('NutritionOrders', [
  { path: "/nutrition-orders", element: <NutritionOrdersPage /> },
  { path: "/nutrition-orders/new", element: <NutritionOrderDetail /> },
  { path: "/nutrition-orders/:id", element: <NutritionOrderDetail /> }
]);
pushFhirRoutes('NutritionProducts', [
  { path: "/nutrition-products", element: <NutritionProductsPage /> },
  { path: "/nutrition-products/new", element: <NutritionProductDetail /> },
  { path: "/nutrition-products/:id", element: <NutritionProductDetail /> }
]);
pushFhirRoutes('Observations', [
  { path: "/observations", element: <ObservationsPage /> },
  { path: "/observations/new", element: <ObservationDetail /> },
  { path: "/observations/:id", element: <ObservationDetail /> }
]);
pushFhirRoutes('OperationOutcomes', [
  { path: "/operation-outcomes", element: <OperationOutcomesPage /> }
]);
pushFhirRoutes('Organizations', [
  { path: "/organizations", element: <OrganizationsPage /> },
  { path: "/organizations/new", element: <OrganizationDetail /> },
  { path: "/organizations/:id", element: <OrganizationDetail /> }
]);
pushFhirRoutes('HealthcareServices', [
  { path: "/healthcare-services", element: <HealthcareServicesPage /> },
  { path: "/healthcare-services/new", element: <HealthcareServiceDetail /> },
  { path: "/healthcare-services/:id", element: <HealthcareServiceDetail /> }
]);
pushFhirRoutes('InsurancePlans', [
  { path: "/insurance-plans", element: <InsurancePlansPage /> },
  { path: "/insurance-plans/new", element: <InsurancePlanDetail /> },
  { path: "/insurance-plans/:id", element: <InsurancePlanDetail /> }
]);
pushFhirRoutes('Patients', [
  { path: "/patients", element: <PatientsDirectory /> },
  { path: "/patients/new", element: <PatientDetail /> },
  { path: "/patients/:id", element: <PatientDetail /> }
]);
pushFhirRoutes('PlanDefinitions', [
  { path: "/plan-definitions", element: <PlanDefinitionsPage /> },
  { path: "/plan-definitions/new", element: <PlanDefinitionDetail /> },
  { path: "/plan-definitions/:id", element: <PlanDefinitionDetail /> }
]);
pushFhirRoutes('Procedures', [
  { path: "/procedures", element: <ProceduresPage /> },
  { path: "/procedures/new", element: <ProcedureDetail /> },
  { path: "/procedures/:id", element: <ProcedureDetail /> }
]);
pushFhirRoutes('Questionnaires', [
  { path: "/questionnaires", element: <QuestionnairesPage /> },
  { path: "/questionnaires/new", element: <QuestionnaireDetail /> },
  { path: "/questionnaires/:id", element: <QuestionnaireDetail /> }
]);
pushFhirRoutes('QuestionnaireResponses', [
  { path: "/questionnaire-responses", element: <QuestionnaireResponsesPage /> },
  { path: "/questionnaire-responses/new", element: <QuestionnaireResponseDetail /> },
  { path: "/questionnaire-responses/:id", element: <QuestionnaireResponseDetail /> }
]);
pushFhirRoutes('ResearchStudies', [
  { path: "/research-studies", element: <ResearchStudiesPage /> },
  { path: "/research-studies/new", element: <ResearchStudyDetail /> },
  { path: "/research-studies/:id", element: <ResearchStudyDetail /> }
]);
pushFhirRoutes('ResearchSubjects', [
  { path: "/research-subjects", element: <ResearchSubjectsPage /> },
  { path: "/research-subjects/new", element: <ResearchSubjectDetail /> },
  { path: "/research-subjects/:id", element: <ResearchSubjectDetail /> }
]);
pushFhirRoutes('RiskAssessments', [
  { path: "/risk-assessments", element: <RiskAssessmentsPage /> },
  { path: "/risk-assessments/new", element: <RiskAssessmentDetail /> },
  { path: "/risk-assessments/:id", element: <RiskAssessmentDetail /> }
]);
pushFhirRoutes('Schedules', [
  { path: "/schedules", element: <SchedulesPage /> },
  { path: "/schedules/new", element: <ScheduleDetail /> },
  { path: "/schedules/:id", element: <ScheduleDetail /> }
]);
pushFhirRoutes('ServiceRequests', [
  { path: "/service-requests", element: <ServiceRequestsPage /> },
  { path: "/service-requests/new", element: <ServiceRequestDetail /> },
  { path: "/service-requests/:id", element: <ServiceRequestDetail /> }
]);
pushFhirRoutes('Substances', [
  { path: "/substances", element: <SubstancesPage /> },
  { path: "/substances/new", element: <SubstanceDetail /> },
  { path: "/substances/:id", element: <SubstanceDetail /> }
]);
pushFhirRoutes('SupplyDeliveries', [
  { path: "/supply-deliveries", element: <SupplyDeliveriesPage /> },
  { path: "/supply-deliveries/new", element: <SupplyDeliveryDetail /> },
  { path: "/supply-deliveries/:id", element: <SupplyDeliveryDetail /> }
]);
pushFhirRoutes('SupplyRequests', [
  { path: "/supply-requests", element: <SupplyRequestsPage /> },
  { path: "/supply-requests/new", element: <SupplyRequestDetail /> },
  { path: "/supply-requests/:id", element: <SupplyRequestDetail /> }
]);
pushFhirRoutes('ValueSets', [
  { path: "/value-sets", element: <ValueSetsPage /> }
]);

// Always-on routes (present even without explicit settings config)
// These still respect global requireAuth if set
pushFhirRoutes('Tasks', [
  { path: "/tasks", element: <TasksPage /> },
  { path: "/tasks/new", element: <TaskDetail /> },
  { path: "/tasks/:id", element: <TaskDetail /> }
], true);
pushFhirRoutes('Practitioners', [
  { path: "/practitioners", element: <PractitionersPage /> },
  { path: "/practitioners/new", element: <PractitionerDetail /> },
  { path: "/practitioners/:id", element: <PractitionerDetail /> }
], true);
pushFhirRoutes('PractitionerRoles', [
  { path: "/practitioner-roles", element: <PractitionerRolesPage /> },
  { path: "/practitioner-roles/new", element: <PractitionerRoleDetail /> },
  { path: "/practitioner-roles/:id", element: <PractitionerRoleDetail /> }
], true);
pushFhirRoutes('Lists', [
  { path: "/lists", element: <ListsPage /> },
  { path: "/lists/new", element: <ListDetail /> },
  { path: "/lists/:id", element: <ListDetail /> }
], true);
pushFhirRoutes('Communications', [
  { path: "/communications", element: <CommunicationsPage /> },
  { path: "/communications/new", element: <CommunicationDetail /> },
  { path: "/communications/:id", element: <CommunicationDetail /> }
], true);

// PACIO Routes are now handled by the pacio-core package
dynamicRoutes.push({
  path: "/my-profile",
  element: <MyProfilePage />,
  requireAuth: true
});

// Setup checklist offered after sign-up (AuthCard → "Begin setup").
dynamicRoutes.push({
  path: "/onramping",
  element: <OnrampingPage />,
  requireAuth: true
});

// ==============================================================================
// Dynamic Routes

let headerNavigation;
let foundMainPage = false;

// ==============================================================================
// WorkflowRegistry Routes (NPM packages)
// Load initially-available routes synchronously so root route resolution can find them.
// StyledMainRouter's useWorkflowRoutes hook handles late-registering workflows.
const npmRoutes = WorkflowRegistry.getRoutes();
if (npmRoutes.length > 0) {
  console.log('[APP] Adding', npmRoutes.length, 'route(s) from WorkflowRegistry');
  npmRoutes.forEach(function(route) {
    dynamicRoutes.push(route);
  });
}

// ==============================================================================
// Atmosphere Package Routes
Object.keys(Package).forEach(function(packageName){
  if(Package[packageName].DynamicRoutes){
    // we try to build up a route from what's specified in the package
    Package[packageName].DynamicRoutes.forEach(function(route){
      // Don't create element here - it will be created in the Routes component
      // Just keep the component reference
      // if(route.component && !route.element) {
      //   route.element = React.createElement(route.component);
      // }

      // Debug logging for swarm route
      if(route.path === '/swarm') {
        console.log('[APP] Swarm route found:', route);
        console.log('[APP] Swarm route element:', route.element);
        console.log('[APP] Swarm route element type:', typeof route.element);
        if(route.element && route.element.$$typeof) {
          console.log('[APP] Swarm element $$typeof:', route.element.$$typeof.toString());
        }
      }

      // Debug logging for routes with requireAuth
      if(route.requireAuth) {
        console.log('[APP] Route requires authentication:', route.path, route);
      }

      dynamicRoutes.push(route);
    });
    if(Package[packageName].MainPage){
      dynamicRoutes.push(Package[packageName].MainPage);
      foundMainPage = true;
    }
  }
});

// ==============================================================================
// Root Route Resolution
// Priority: settings.public.defaults.route > Atmosphere MainPage > GettingStartedPage
//
// This runs AFTER Atmosphere packages are scanned so that all routes
// (including package-provided ones like /pacio-exam-room) are available.

let defaultRoutePath = get(Meteor, 'settings.public.defaults.route', '/');

if (defaultRoutePath && defaultRoutePath !== '/') {
  let matchingRoute = dynamicRoutes.find(route => route.path === defaultRoutePath);

  // Also check WorkflowRegistry routes (NPM workflow packages)
  if (!matchingRoute) {
    matchingRoute = WorkflowRegistry.getRoutes().find(route => route.path === defaultRoutePath);
  }

  if (matchingRoute && matchingRoute.element) {
    // Replace or add the "/" route with the settings-specified component.
    // The root route is an ALIAS of the matched route, so it must inherit that
    // route's guard semantics (requireAuth / requirePatient) — otherwise "/"
    // renders the page bare and bypasses the guards that "/chronicle" enforces.
    const rootIndex = dynamicRoutes.findIndex(r => r.path === '/');
    if (rootIndex !== -1) {
      dynamicRoutes[rootIndex] = {
        ...dynamicRoutes[rootIndex],
        element: matchingRoute.element,
        requireAuth: matchingRoute.requireAuth || dynamicRoutes[rootIndex].requireAuth || false,
        requireAdmin: matchingRoute.requireAdmin || dynamicRoutes[rootIndex].requireAdmin || false,
        requirePatient: matchingRoute.requirePatient || dynamicRoutes[rootIndex].requirePatient || false
      };
    } else {
      dynamicRoutes.push({
        path: '/',
        element: matchingRoute.element,
        requireAuth: matchingRoute.requireAuth || false,
        requireAdmin: matchingRoute.requireAdmin || false,
        requirePatient: matchingRoute.requirePatient || false
      });
    }
    console.log('[APP] Root route overridden by settings.public.defaults.route:', defaultRoutePath);
  } else {
    console.warn(`[APP] Default route "${defaultRoutePath}" not found in dynamicRoutes. Using existing "/" route.`);
    if (!foundMainPage) {
      dynamicRoutes.push({ path: '/', element: <ExtensiblePage name="WelcomePage" DefaultComponent={WelcomePage} /> });
    }
  }
} else if (!foundMainPage) {
  dynamicRoutes.push({ path: '/', element: <ExtensiblePage name="WelcomePage" DefaultComponent={WelcomePage} /> });
}

// Apply requireAuth to root route if configured
const requireAuthOnRoot = get(Meteor, 'settings.public.defaults.requireAuthOnRoot', false);
if (requireAuthOnRoot) {
  const rootRoute = dynamicRoutes.find(r => r.path === '/');
  if (rootRoute) {
    rootRoute.requireAuth = true;
    console.log('[APP] Root route requires authentication (settings.public.defaults.requireAuthOnRoot)');
  }
}

// ==============================================================================
// Router
console.log('Total dynamic routes:', dynamicRoutes.length);
console.log('All routes:', dynamicRoutes.map(r => r.path));

// ==============================================================================
// Security Based Routing

// patient authentication function
const requireAuth = (nextState, replace) => {
  // do we even need to authorize?
  if(get(Meteor, 'settings.public.defaults.requireAuthorization')){
    // yes, this is a restricted page
    if (!Meteor.loggingIn() && !Meteor.currentUser()) {
      // we're in the compiled desktop app that somebody purchased or downloaded
      // so no need to go to the landing page
      // lets just take them to the signin page
      if(Meteor.isDesktop){
        replace({
          pathname: '/signin',
          state: { nextPathname: nextState.location.pathname }
        });  
      } else {

        // we're in the general use case
        // user is trying to access a route that requires authorization, but isn't signed in
        // redirect them to the landing page
        if(get(Meteor, 'settings.public.defaults.landingPage')){
          replace({
            pathname: get(Meteor, 'settings.public.defaults.landingPage'),
            state: { nextPathname: nextState.location.pathname }
          });    
        } else {
          replace({
            pathname: '/landing-page',
            state: { nextPathname: nextState.location.pathname }
          });    
        }

      }
    }

  } else {
  // apparently we don't need to authorize;
  // so lets just continue (i.e. everybody is authorized)
    if(get(Meteor, 'settings.public.defaults.route')){
      // hey, a default route is specified
      // lets go there
      replace({
        pathname: get(Meteor, 'settings.public.defaults.route'),
        state: { nextPathname: nextState.location.pathname }
      });  
    }

    // can't find anywhere else to go to, so lets just go to the root path 
    // ¯\_(ツ)_/¯
  }
};

// practitioner authentication function
const requirePractitioner = (nextState, replace) => {
  if (!Roles.userIsInRole(get(Meteor.currentUser(), '_id'), 'practitioner')) {
    replace({
      pathname: '/need-to-be-practitioner',
      state: { nextPathname: nextState.location.pathname }
    });
  }
};
// practitioner authentication function
const requreSysadmin = (nextState, replace) => {
  if (!Roles.userIsInRole(get(Meteor.currentUser(), '_id'), 'sysadmin')) {
    replace({
      pathname: '/need-to-be-sysadmin',
      state: { nextPathname: nextState.location.pathname }
    });
  }
};



//===============================================================================================================
// Analytics
//
// PHI discipline: pageviews report the route SHAPE only. Raw URLs carry
// FHIR/Mongo ids and OAuth codes (/patients/:id, ?connect-code=...), so
// GA4's automatic page_view is disabled (it sends the full page_location
// including the query string) and every hit overrides page_location/page_path
// with the scrubbed path (enforced in imports/lib/analyticsEvents.js).

let analyticsMeasurementId = get(Meteor, 'settings.public.google.analytics.measurementId')

import ReactGA from "react-ga4";
import { getAnalyticsConsent, onAnalyticsConsentChange } from '/imports/lib/analyticsConsent';

// GA4 sets cookies, so initialization waits for explicit consent
// (AnalyticsConsentBanner). No measurementId -> nothing ever loads.
let analyticsInitialized = false;
function initAnalyticsIfConsented() {
  if (analyticsInitialized || !analyticsMeasurementId) { return; }
  if (getAnalyticsConsent() !== 'granted') { return; }
  ReactGA.initialize(analyticsMeasurementId, {
    debug: get(Meteor, 'settings.public.google.analytics.debug', false),
    gtagOptions: {
      send_page_view: false,
      anonymize_ip: true
    }
  });
  analyticsInitialized = true;
}
initAnalyticsIfConsented();
onAnalyticsConsentChange(initAnalyticsIfConsented);

// logPageView removed — dispatch is now handled by analyticsEvents.js via
// AnalyticsPageViews component (useLocation-driven, deduped, with
// consent-grant replay). See imports/lib/analyticsEvents.js.





// ==============================================================================
// Slideout Cards ???


if(Meteor.isClient){
  Session.setDefault('slideOutCardsVisible', true);
  Session.setDefault('externalContentUrl', get(Meteor, 'settings.public.iframe.url', ''));
  Session.setDefault('secondPanelOpen', false);
}
export function SlideOutCards(props){


  const slideOutCardsVisible = useTracker(function(){
    return Session.get('slideOutCardsVisible')
  }, []);

  console.log('slideOutCardsVisible', slideOutCardsVisible)

  let overlayContainerStyle = {
    position: 'fixed',
    top: '0px',
    left: '0px',
    height: '100%', 
    width: '100%'
  }

  let overlayStyle = {
    position: 'absolute',
    float: 'right',    
    top: '128px',
    right: '73px',
    height: window.innerHeight - 64 + 'px',
    width: '400px',
    transition: '.7s'
  }

  if(slideOutCardsVisible){
    overlayStyle.right = '-473px';
  }


  return <div id='slideoutCardsContainer' style={overlayContainerStyle}>
    <Card id='slideoutCards' style={overlayStyle}>
      <CardHeader title="Slideout" />
    </Card>
  </div>
}



//===============================================================================================================
// Theming — moved to CustomThemeProvider.jsx (C-4)

import { CustomThemeProvider, useTheme, getThemeSetting } from './CustomThemeProvider.jsx';
export { CustomThemeProvider, useTheme, getThemeSetting };
import { isColorBackground, colorFromBackground } from './theme/backgroundValue.js';




if(Meteor.isClient){
  Session.setDefault('canvasBackgroundColor', "#f2f2f2")
}


const drawerWidth =  get(Meteor, 'settings.public.defaults.drawerWidth', 280);
const defaultCanvasColor =  get(Meteor, 'settings.public.theme.palette.canvasColor', "#f2f2f2");

// custom hook to listen to the resize event
function useWindowSize() {
  const [size, setSize] = useState([0, 0]);

  // useLayoutEffect only works on the client!
  if(Meteor.isClient){
    useLayoutEffect(() => {
      function updateSize() {
        setSize([window.innerWidth, window.innerHeight]);
      }
      window.addEventListener('resize', updateSize);
      updateSize();
      return () => window.removeEventListener('resize', updateSize);
    }, []);  
  }
  return size;
}




// ==============================================================================
// Main App


export function App(props){

  // const { theme, toggleTheme } = useTheme();


  
  // if(typeof logger === "undefined"){
  //   logger = props.logger;
  // }
  
  // logger.debug('Rendering the main App.');
  // logger.verbose('client.app.layout.App');
  // logger.data('App.props', {data: props}, {source: "AppContainer.jsx"});

  // console.info('Rendering the App.');
  // console.debug('client.app.layout.App');
  // console.data('App.props', {data: props}, {source: "AppContainer.jsx"});


  // ------------------------------------------------------------------
  // Props  

  const { staticContext, startAdornment,  ...otherProps } = props;

  // ------------------------------------------------------------------
  // SMART on FHIR Oauth Scope  

  let searchParams = new URLSearchParams(window.location.search);
  if(get(Meteor, 'settings.public.enableEhrLaunchContext')){
    if(searchParams){

      searchParams.forEach(function(value, key){
        console.log(key + ': ' + value); 
      });
  
      if(searchParams.get('iss')){
        Session.set('smartOnFhir_iss', searchParams.get('iss'));
      }
      if(searchParams.get('launch')){
        Session.set('smartOnFhir_launch', searchParams.get('launch'));
      }
      if(searchParams.get('code')){
        Session.set('smartOnFhir_code', searchParams.get('code'));
      }
      if(searchParams.get('scope')){
        Session.set('smartOnFhir_scope', searchParams.get('scope'));
      }
  
      if(searchParams.state){
        Session.set('smartOnFhir_state', searchParams.state);
      }        
    }  
  }

  // ------------------------------------------------------------------
  // App UI State

  const [drawerIsOpen, setDrawerIsOpen] = useState(false);
  const [appWidth, appHeight] = useWindowSize();



  // ------------------------------------------------------------------
  // Pathname Updates

  const navigate = useNavigation();
  useEffect(() => {
    // Storing navigate function globally
    window.globalNavigate = navigate;
  }, [navigate]);

  useEffect(() => {
    if(get(props, 'location.pathname')){
      console.info('Location pathname was changed.  Setting the session variable: ' + props.location.pathname);
      Session.set('pathname', props.location.pathname);
    }

    if(document.getElementById("reactCanvas") && !Meteor.isCordova){
      document.getElementById("reactCanvas").setAttribute("style", "bottom: 0px; background: " + defaultCanvasColor + ";");
      document.getElementById("reactCanvas").setAttribute("background", defaultCanvasColor);
    }
  }, [props])


  // ------------------------------------------------------------------
  // Dynamic Layout CSS Variables
  // Sets CSS variables for header/footer heights based on visibility state

  const displayNavbars = useTracker(function(){
    return Session.get("displayNavbars");
  }, []);

  const showProminentHeader = useTracker(function(){
    const prominentHeaderSetting = get(Meteor, 'settings.public.defaults.prominentHeader', false);
    const selectedPatient = Session.get("selectedPatient");
    const selectedPatientId = Session.get("selectedPatientId");
    const hasPatient = !!(selectedPatient || selectedPatientId);
    return prominentHeaderSetting && hasPatient;
  }, []);

  // Set CSS variables on document root for dynamic layout calculations
  useLayoutEffect(function(){
    const headerHeight = (displayNavbars !== false) ? (showProminentHeader ? 128 : 64) : 0;
    const footerHeight = (displayNavbars !== false) ? 64 : 0;

    document.documentElement.style.setProperty('--header-height', `${headerHeight}px`);
    document.documentElement.style.setProperty('--footer-height', `${footerHeight}px`);
    document.documentElement.style.setProperty('--total-nav-height', `${headerHeight + footerHeight}px`);
  }, [displayNavbars, showProminentHeader]);


  // ------------------------------------------------------------------
  // Keyboard Shortcut Event Listeners
  // Bridges custom DOM events from hotkeys.js to React state

  useEffect(() => {
    function onToggleDrawer() {
      setDrawerIsOpen(prev => !prev);
    }
    function onToggleFhirModules() {
      const current = get(Meteor, 'settings.public.defaults.sidebar.menuItems.FhirAutoLinks', false);
      set(Meteor, 'settings.public.defaults.sidebar.menuItems.FhirAutoLinks', !current);
      Session.set('settingsRefreshRequest', Date.now());
    }
    function onToggleIndexPage() {
      const current = get(Meteor, 'settings.public.defaults.sidebar.menuItems.IndexPage', false);
      set(Meteor, 'settings.public.defaults.sidebar.menuItems.IndexPage', !current);
      Session.set('settingsRefreshRequest', Date.now());
    }
    function onToggleConstructionZone() {
      const current = get(Meteor, 'settings.public.defaults.sidebar.menuItems.ConstructionZone', false);
      set(Meteor, 'settings.public.defaults.sidebar.menuItems.ConstructionZone', !current);
      Session.set('settingsRefreshRequest', Date.now());
    }
    function onToggleServerConfiguration() {
      const current = get(Meteor, 'settings.public.defaults.sidebar.menuItems.ServerConfiguration', false);
      set(Meteor, 'settings.public.defaults.sidebar.menuItems.ServerConfiguration', !current);
      Session.set('settingsRefreshRequest', Date.now());
    }
    function onToggleHomePage() {
      const current = get(Meteor, 'settings.public.defaults.sidebar.menuItems.HomePage', false);
      set(Meteor, 'settings.public.defaults.sidebar.menuItems.HomePage', !current);
      Session.set('settingsRefreshRequest', Date.now());
    }

    window.addEventListener('toggleDrawer', onToggleDrawer);
    window.addEventListener('toggleFhirModules', onToggleFhirModules);
    window.addEventListener('toggleIndexPage', onToggleIndexPage);
    window.addEventListener('toggleConstructionZone', onToggleConstructionZone);
    window.addEventListener('toggleServerConfiguration', onToggleServerConfiguration);
    window.addEventListener('toggleHomePage', onToggleHomePage);
    return () => {
      window.removeEventListener('toggleDrawer', onToggleDrawer);
      window.removeEventListener('toggleFhirModules', onToggleFhirModules);
      window.removeEventListener('toggleIndexPage', onToggleIndexPage);
      window.removeEventListener('toggleConstructionZone', onToggleConstructionZone);
      window.removeEventListener('toggleServerConfiguration', onToggleServerConfiguration);
      window.removeEventListener('toggleHomePage', onToggleHomePage);
    };
  }, []);


  // ------------------------------------------------------------------
  // User Interface Methods

  function handleDrawerOpen(){
    logger.trace('App.handleDrawerOpen()')
    setDrawerIsOpen(!drawerIsOpen);
  };

  function handleDrawerClose(){
    setDrawerIsOpen(false);
    logger.trace('App.handleDrawerClose()')

  };

  const handleDrawerToggle = () => {
    setDrawerIsOpen(!drawerIsOpen);
  };



  // ------------------------------------------------------------------
  // Social Media Registration  

  let socialmedia = {
    title: get(Meteor, 'settings.public.socialmedia.title', ''),
    type: get(Meteor, 'settings.public.socialmedia.type', ''),
    url: get(Meteor, 'settings.public.socialmedia.url', ''),
    image: get(Meteor, 'settings.public.socialmedia.image', ''),
    description: get(Meteor, 'settings.public.socialmedia.description', ''),
    site_name: get(Meteor, 'settings.public.socialmedia.site_name', ''),
    author: get(Meteor, 'settings.public.socialmedia.author', '')
  }

  let helmet;
  let headerTags = [];
  // getThemeSetting strips adornments like !important at ingestion
  let themeColor = getThemeSetting('settings.public.theme.palette.appBarColor', "#669f64");

  let initialScale = 1.0; 

  headerTags.push(<meta key='theme' name="theme-color" content={themeColor} />)
  headerTags.push(<meta key='utf-8' charSet="utf-8" />);    
  // headerTags.push(<meta name="viewport" key='viewport' property="viewport" content={"initial-scale=" + initialScale + ", minimal-ui, minimum-scale=" + initialScale + ", maximum-scale=" + initialScale + ", width=device-width, height=device-height, user-scalable=no"} />);
  headerTags.push(<meta name="viewport" key='viewport' property="viewport" content={"initial-scale=" + initialScale + ", minimal-ui, minimum-scale=" + initialScale + ", maximum-scale=" + initialScale + ", width=device-width, height=device-height"} />);
  headerTags.push(<meta name="description" key='description' property="description" content={get(Meteor, 'settings.public.title', "Node on FHIR")} />);
  headerTags.push(<title key='title'>{get(Meteor, 'settings.public.title', "Node on FHIR")}</title>);

  if(get(Meteor, 'settings.public.socialmedia')){
    //headerTags.push(<title>{socialmedia.title}</title>);    
    headerTags.push(<link key='canonical' rel="canonical" href={socialmedia.url} />);    
    headerTags.push(<meta prefix="og: http://ogp.me/ns#" key='og:title' property="og:title" content={socialmedia.title} />);
    headerTags.push(<meta prefix="og: http://ogp.me/ns#" key='og:type' property="og:type" content={socialmedia.type} />);
    headerTags.push(<meta prefix="og: http://ogp.me/ns#" key='og:url' property="og:url" content={socialmedia.url} />);
    headerTags.push(<meta prefix="og: http://ogp.me/ns#" key='og:image' property="og:image" content={socialmedia.image} />);
    headerTags.push(<meta prefix="og: http://ogp.me/ns#" key='og:description' property="og:description" content={socialmedia.description} />);
    headerTags.push(<meta prefix="og: http://ogp.me/ns#" key='og:site_name' property="og:site_name" content={socialmedia.site_name} />);
    headerTags.push(<meta prefix="og: http://ogp.me/ns#" key='og:author' property="og:author" content={socialmedia.author} />);
    headerTags.push(<meta key='twitter:card' name="twitter:card" content="summary_large_image" />);
    headerTags.push(<meta key='twitter:title' name="twitter:title" content={socialmedia.title} />);
    headerTags.push(<meta key='twitter:description' name="twitter:description" content={socialmedia.description} />);
    headerTags.push(<meta key='twitter:image' name="twitter:image" content={socialmedia.image} />);
  }

  helmet = <Helmet>
    { headerTags }
  </Helmet>



  // if(theme === "light"){
  //   mainAppStyle.background = backgroundCanvas;
  // } else {
  //   mainAppStyle.background = backgroundCanvasDark;
  // }


  // Overridable app chrome (components map on a workflow's default export).
  // Resolved at render time so a brand package can replace either wholesale.
  const HeaderComponent = useOverridableComponent('Header', Header);
  const FooterComponent = useOverridableComponent('Footer', Footer);

  // --app-height is 100dvh where the browser supports it (client/main.css), so
  // the shell fits the VISIBLE viewport on phones and tablets, whose 100vh is
  // taller than the screen while the browser toolbars are showing.
  let renderContents = <div { ...otherProps } style={{height: 'var(--app-height, 100vh)', display: 'flex', flexDirection: 'column'}}>
    { helmet }
    <div id='primaryFlexPanel' style={{height: '100%', display: 'flex', flexDirection: 'column'}}>
      <SkipLink />
      <CustomThemeProvider>
        <LiveRegionProvider>
        <Router>
          <AnalyticsPageViews />
          <NavigationProvider>
            <HeaderComponent
              drawerIsOpen={drawerIsOpen}
              handleDrawerOpen={handleDrawerOpen}
              headerNavigation={headerNavigation}
              history={window.history}
              { ...otherProps }
            />
            <SideDrawer
              drawerIsOpen={drawerIsOpen}
              onDrawerClose={function(){setDrawerIsOpen(false)}}
              location={props.location}
              history={window.history}
              { ...otherProps } />
            <WelcomeDialog />
            <SessionInspectorDialog />
            <AnalyticsConsentBanner />
            <ContextSidebar />
            <ThemeDialog />
            <AmbianceTuningHud />
            <AboutDialog />
            <AppSnackbar />
            <Box sx={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
              <StyledMainRouter style={{flex: 1}} />
              <SecondaryIframePanel />
            </Box>
            <FooterComponent
              drawerIsOpen={drawerIsOpen}
              location={props.location}
              history={window.history}
              { ...otherProps }
            />
          </NavigationProvider>
        </Router>
        </LiveRegionProvider>
      </CustomThemeProvider>
    </div>
  </div>

  return(renderContents)
};

function StyledMainRouter(props){

  const {children, style, ...otherProps} = props;
  const { theme, toggleTheme } = useTheme();

  // Get workflow routes reactively - will re-render when workflows are registered
  const { workflowRoutes, isLoading } = useWorkflowRoutes();

  // Combine static dynamicRoutes with workflow routes
  const allRoutes = useMemo(() => {
    const routes = [...dynamicRoutes];

    // Add workflow routes if not already present
    workflowRoutes.forEach(route => {
      if (!routes.find(r => r.path === route.path)) {
        routes.push(route);
      }
    });

    return routes;
  }, [workflowRoutes]);

  // Overridable chrome/fallback components (components map on a workflow's
  // default export; legacy notFoundPage/noPatientSelectedPage keys map into
  // the same registry slots). PatientGuard self-resolves NoSelectedPatientPage.
  const NotFoundComponent = useOverridableComponent('NotFoundPage', NotFoundPage);
  const ErrorPageComponent = useOverridableComponent('ErrorPage', ErrorPage);
  const LoadingComponent = useOverridableComponent('LoadingPage', LoadingPage);
  // Optional route guard supplied by a licensing package (LicenseGuard slot).
  // Core has no default: with nothing registered, routes are not wrapped.
  const LicenseGuardComponent = useOverridableComponent('LicenseGuard', null);

  // Track if prominent header is shown
  const showProminentHeader = useTracker(function(){
    const prominentHeaderSetting = get(Meteor, 'settings.public.defaults.prominentHeader', false);
    const selectedPatient = Session.get("selectedPatient");
    const selectedPatientId = Session.get("selectedPatientId");
    // Check if we have either a selected patient object or ID
    const hasPatient = !!(selectedPatient || selectedPatientId);
    return prominentHeaderSetting && hasPatient;
  }, []);

  // Track navbar visibility for padding adjustments
  const displayNavbars = useTracker(function(){
    return Session.get("displayNavbars");
  }, []);

  // Active-route capability lookup: ambiance paints ONLY on routes that
  // declare enableAmbiance (the constraint that makes ambiance safe — spec
  // docs/superpowers/specs/2026-08-03-ambiance-experience-zone-design.md).
  // This also ends the historical leak where every route showed the photo
  // through canvas gaps.
  const routerLocation = useLocation();
  const activeRoute = allRoutes.find(function(r) {
    return r.path && matchPath({ path: r.path, end: true }, routerLocation.pathname);
  }) || null;
  const activeAllowsAmbiance = !!get(activeRoute, 'enableAmbiance');

  // Single source of truth: consume the palette computed by CustomThemeProvider
  // (settings-sanitized via getThemeSetting) instead of re-deriving page
  // background from Meteor.settings here. This was the second palette
  // authority that caused theme drift between the router and MUI tokens.
  const muiTheme = useMuiTheme();
  const backgroundStyle = get(muiTheme, 'palette.background.default', theme === 'light' ? '#f6f6f6' : '#121212');

  let mainAppStyle = {
    position: 'relative',
    height: '100%',
    overflowY: 'auto',
    overflowX: 'hidden',
    transition: 'padding-top 0.3s ease-in-out',
    // backgroundColor longhand, NOT the `background` shorthand: React re-sets only
    // changed style keys on rerender, and re-setting the shorthand (mode toggle
    // changes the color) resets backgroundSize/Repeat/Position to initial, which
    // tiles the ambiance image instead of covering.
    backgroundColor: backgroundStyle,
    ...style // Merge the passed style prop
  }

  // Ambiance background (the decade-old themeBackgrounds axis; the ThemeDialog
  // carousel writes settings.public.theme.backgroundImagePath). AppCanvas — the
  // old renderer — is retired; the scroll region is now the single canvas, so
  // the image layers over background.default here. Reactive: StyledMainRouter
  // consumes useMuiTheme(), which regenerates on themeRefreshRequest, so
  // setThemeBackground() repaints without reload. Cover + fixed so the photo
  // sits behind the (opaque background.paper) content as ambiance.
  // Solid 'color:' entries (themeBackgrounds EARTH_TONES) paint backgroundColor instead.
  const ambianceBackground = get(Meteor, 'settings.public.theme.backgroundImagePath', '');
  if (ambianceBackground && activeAllowsAmbiance) {
    if (isColorBackground(ambianceBackground)) {
      // Solid ambiance: override the canvas color, no image layer.
      mainAppStyle.backgroundColor = colorFromBackground(ambianceBackground);
    } else {
      mainAppStyle.backgroundImage = 'url(' + ambianceBackground + ')';
      mainAppStyle.backgroundSize = 'cover';
      mainAppStyle.backgroundPosition = 'center';
      mainAppStyle.backgroundAttachment = 'fixed';
    }
  }

  // NOTE: No paddingTop offset for the prominent header here. The #header Box is
  // in document flow with height: var(--header-height), which already grows to
  // 128px (main toolbar + prominent header) when a patient is selected. Adding a
  // paddingTop here double-counted the prominent header, pushing content down an
  // extra 64px. The header height is the single source of the offset.

  // Show loading spinner while workflows are loading (only if manifest has entries)
  if (isLoading) {
    return (
      <main id='mainAppRouter' style={{...mainAppStyle, display: 'flex', justifyContent: 'center', alignItems: 'center'}}>
        <LoadingComponent />
      </main>
    );
  }

  return (<main id='mainAppRouter' style={mainAppStyle}>
    <Routes>
      {allRoutes.map((route, index) => {
        // Get the element - create from component if needed
        const routeElement = route.element || (route.component ? React.createElement(route.component) : null);

        // Per-route boundary: a throwing page shows a recoverable Alert instead of
        // white-screening the whole app. Keyed per route so navigating away remounts
        // a fresh boundary (error boundaries don't self-reset on route change).
        // Guards compose from the inside out: ErrorBoundary hugs the page,
        // AmbianceZone provides the zone composition/theme on flagged routes,
        // `requirePatient` swaps in the no-patient page when no patient is
        // selected, and `requireAuth` stays outermost so authentication is
        // checked first: requireAuth > requirePatient > AmbianceZone > ErrorBoundary > page.
        let element = (
          <ErrorBoundary
            key={'eb-' + (route.path || index)}
            fallback={<ErrorPageComponent routePath={route.path} />}
          >
            {routeElement}
          </ErrorBoundary>
        );
        if (route.enableAmbiance || route.enableFluidInterface) {
          element = (
            <AmbianceZone ambiance={!!route.enableAmbiance} fluid={!!route.enableFluidInterface} defaultSurface={route.defaultSurface}>
              {element}
            </AmbianceZone>
          );
        }
        if (route.requirePatient) {
          element = <PatientGuard>{element}</PatientGuard>;
        }
        if (LicenseGuardComponent) {
          // Every route goes through the registered guard, which passes most
          // of them straight through. It gets the route's own `requireLicense`
          // feature (when the route declares one) and its path, so a build can
          // also guard a route it does not own. Inside the auth guards, so
          // sign-in is settled first.
          element = (
            <LicenseGuardComponent feature={route.requireLicense || null} routePath={route.path}>
              {element}
            </LicenseGuardComponent>
          );
        }
        if (route.requireAdmin) {
          // Admin or sysadmin only; covers the signed-out case itself.
          element = <AdminGuard>{element}</AdminGuard>;
        } else if (route.requireAuth) {
          element = <AuthGuard>{element}</AuthGuard>;
        }
        return <Route key={index} path={route.path} element={element} />;
      })}
      {/* Fallback route for 404 Not Found (overridable via components: { NotFoundPage }) */}
      <Route path="*" element={<NotFoundComponent />} />
    </Routes>
  </main>)
}


//===============================================================================================================
// Secondary Iframe Panel (2up mode)

function SecondaryIframePanel(){
  const secondPanelOpen = useTracker(function(){
    return Session.get('secondPanelOpen');
  }, []);
  const secondPanelUrl = useTracker(function(){
    return Session.get('externalContentUrl');
  }, []);

  const iframeEnabled = get(Meteor, 'settings.public.iframe.enabled', false);
  const defaultWidth = get(Meteor, 'settings.public.iframe.defaultWidth', '50%');
  const showAddressBar = get(Meteor, 'settings.public.iframe.showAddressBar', true);

  if(!iframeEnabled || !secondPanelOpen || !secondPanelUrl){
    return null;
  }

  return (
    <Box sx={{
      width: { xs: '100%', md: defaultWidth },
      position: { xs: 'absolute', md: 'relative' },
      right: 0,
      top: 0,
      bottom: 0,
      zIndex: { xs: 1200, md: 'auto' },
      borderLeft: { xs: 0, md: 1 },
      borderColor: 'divider',
      display: 'flex',
      flexDirection: 'column',
      overflow: 'hidden',
      backgroundColor: 'background.paper'
    }}>
      <ExternalContentPanel
        url={secondPanelUrl}
        showAddressBar={showAddressBar}
        onClose={function(){
          Session.set('secondPanelOpen', false);
        }}
        height="100%"
      />
    </Box>
  );
}