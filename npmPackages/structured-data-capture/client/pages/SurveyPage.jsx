// npmPackages/structured-data-capture/client/pages/SurveyPage.jsx
//
// Settings-driven survey route. Resolves a FHIR Questionnaire from the
// Questionnaires collection by the :id route param (falling back to
// Meteor.settings.public.survey.questionnaire), creates an in-progress
// QuestionnaireResponse draft for the selected patient, then renders the shared
// QuestionnaireForm bound to that draft (autosave -> update, submit -> completed).
//
//   /survey            -> settings.public.survey.questionnaire (e.g. "PROMIS-10")
//   /survey/:id        -> questionnaire resolved by id/url/title
//   ?response=<_id>    -> reopen that QuestionnaireResponse instead of creating
//                         a draft: in-progress resumes editing, anything else
//                         opens read-only
//   ?next= / ?home=    -> where cancel and the thank-you redirect go
//                         (WorkflowNavigation contract); default
//                         /structured-data-capture
//
// Resolution honors an optional alias map (settings.public.survey.aliases) so a
// friendly string like "PROMIS-10" maps to a concrete questionnaire id.

import React, { useState, useEffect, useRef } from 'react';
import { Meteor } from 'meteor/meteor';
import { Session } from 'meteor/session';
import { useTracker } from 'meteor/react-meteor-data';
import { get } from 'lodash';
import {
  Box,
  Container,
  Alert,
  AlertTitle,
  CircularProgress,
  Typography,
  Button
} from '@mui/material';
// CJS module: default import, then destructure.
import WorkflowNavigation from '/imports/lib/WorkflowNavigation.js';
const { resolveWorkflowExit } = WorkflowNavigation;
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import { QuestionnaireForm } from '../components/QuestionnaireForm';
import { SmartAssistantModal } from '../components/SmartAssistantModal';
import { ResponseUtils } from '../../lib/ResponseUtils';
import { SmartDefaults } from '../../lib/SmartDefaults';

// Router/theme hooks via the Honeycomb-provided globals (same pattern as the
// sibling pages — avoids direct react-router-dom import coupling).
let useNavigate;
let useParams;
let useAppTheme;
Meteor.startup(function() {
  useNavigate = Meteor.useNavigate;
  useAppTheme = Meteor.useTheme;
  useParams = Meteor.useParams;
});

// Resolve a questionnaire key against the loaded questionnaires. Prioritized
// exact matches first (avoids the _id/id OR-collision anti-pattern), then a
// friendly contains-match on title/name as a last resort.
function resolveQuestionnaire(questionnaires, rawKey) {
  if (!rawKey || !Array.isArray(questionnaires) || questionnaires.length === 0) {
    return null;
  }

  // Apply alias map (e.g. { "PROMIS-10": "PROMIS-10-GlobalHealth" }).
  const aliases = get(Meteor, 'settings.public.survey.aliases', {});
  const key = get(aliases, rawKey, rawKey);

  return (
    questionnaires.find(function(q) { return get(q, '_id') === key; }) ||
    questionnaires.find(function(q) { return get(q, 'id') === key; }) ||
    questionnaires.find(function(q) { return get(q, 'url') === key; }) ||
    questionnaires.find(function(q) { return get(q, 'title') === key; }) ||
    questionnaires.find(function(q) { return get(q, 'name') === key; }) ||
    questionnaires.find(function(q) {
      const k = String(key).toLowerCase();
      return (
        String(get(q, 'title', '')).toLowerCase().indexOf(k) !== -1 ||
        String(get(q, 'name', '')).toLowerCase().indexOf(k) !== -1
      );
    }) ||
    null
  );
}

export default function SurveyPage() {
  const navigate = useNavigate ? useNavigate() : function() {};
  const params = useParams ? useParams() : {};

  // Theme (isDark pattern, consistent with sibling SDC pages)
  const appTheme = useAppTheme ? useAppTheme() : { theme: 'light' };
  const isDark = appTheme.theme === 'dark';
  const pageBgColor = isDark ? '#121212' : '#f5f5f5';
  const cardBgColor = isDark ? '#1e1e1e' : '#ffffff';
  const cardTextColor = isDark ? 'rgba(255, 255, 255, 0.87)' : 'rgba(0, 0, 0, 0.87)';
  const paperBgColor = isDark ? '#2a2a2a' : '#ffffff';
  const borderColor = isDark ? 'rgba(255, 255, 255, 0.23)' : 'rgba(0, 0, 0, 0.23)';

  // The requested questionnaire key: :id route param, else the settings default.
  const requestedKey = get(params, 'id') || get(Meteor, 'settings.public.survey.questionnaire', '');

  // Query params: an existing response to reopen, and the workflow exit.
  // The settings-default tier is skipped ('') so pages that pass neither
  // ?next= nor ?home= keep the legacy exit.
  const search = typeof window !== 'undefined' ? window.location.search : '';
  const existingResponseId = new URLSearchParams(search).get('response');
  const exitPath = resolveWorkflowExit(search, '', '/structured-data-capture');

  // Patient context + loaded questionnaires (reactive)
  // The autopublish.* publications only exist when
  // settings.private.fhir.autopublishSubscriptions is on (development). Where it
  // is off (e.g. the Chronicle settings) the subscription is rejected and never
  // becomes ready, so track that instead of waiting on it forever.
  const [subscriptionUnavailable, setSubscriptionUnavailable] = useState(false);

  const { patient, patientId, questionnairesReady, subscribedQuestionnaire } = useTracker(function() {
    const handle = Meteor.subscribe('autopublish.Questionnaires', {}, { limit: 1000 }, {
      onStop: function(error) {
        if (error) {
          console.warn('[SurveyPage] autopublish.Questionnaires unavailable; using questionnaires.get instead:', error.reason || error.message);
          setSubscriptionUnavailable(true);
        }
      }
    });
    const Questionnaires = get(Meteor, 'Collections.Questionnaires');
    const allQuestionnaires = Questionnaires ? Questionnaires.find({}).fetch() : [];

    return {
      patient: Session.get('selectedPatient'),
      patientId: Session.get('selectedPatientId'),
      questionnairesReady: handle.ready(),
      subscribedQuestionnaire: resolveQuestionnaire(allQuestionnaires, requestedKey)
    };
  }, [requestedKey]);

  // Direct fetch by _id, independent of any publication. Covers deployments
  // without autopublish; title/url keys still resolve through the subscription.
  const [fetched, setFetched] = useState({ key: null, status: 'idle', questionnaire: null });
  const hasSubscribedQuestionnaire = Boolean(subscribedQuestionnaire);

  useEffect(function() {
    if (!requestedKey || hasSubscribedQuestionnaire) {
      return;
    }
    let cancelled = false;
    const aliases = get(Meteor, 'settings.public.survey.aliases', {});
    const questionnaireId = String(get(aliases, requestedKey, requestedKey));

    setFetched({ key: requestedKey, status: 'loading', questionnaire: null });
    Meteor.rpc('questionnaires.get', { questionnaireId: questionnaireId })
      .then(function(result) {
        if (!cancelled) {
          setFetched({ key: requestedKey, status: 'done', questionnaire: result || null });
        }
      })
      .catch(function(error) {
        // not-found is an expected outcome here (key may be a title or url).
        console.warn('[SurveyPage] questionnaires.get did not resolve "' + questionnaireId + '":', error.reason || error.message);
        if (!cancelled) {
          setFetched({ key: requestedKey, status: 'done', questionnaire: null });
        }
      });

    return function() { cancelled = true; };
  }, [requestedKey, hasSubscribedQuestionnaire]);

  const fetchIsCurrent = fetched.key === requestedKey;
  const questionnaire = subscribedQuestionnaire || (fetchIsCurrent ? fetched.questionnaire : null);
  const stillResolving = Boolean(requestedKey) && (
    !fetchIsCurrent
    || fetched.status !== 'done'
    || (!questionnairesReady && !subscriptionUnavailable)
  );

  // Draft QuestionnaireResponse state
  const [draftResponse, setDraftResponse] = useState(null);
  const [draftId, setDraftId] = useState(null);
  const [draftError, setDraftError] = useState(null);
  const creatingForKeyRef = useRef(null);

  // Smart Assistant (FillBot / BYOLLMK) — AI prefill provenance (chips) + modal state
  const [aiLinkIds, setAiLinkIds] = useState([]);
  const [prefillVersion, setPrefillVersion] = useState(0);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [lastAssistantSummary, setLastAssistantSummary] = useState(null);

  const canonicalId = get(questionnaire, '_id') || get(questionnaire, 'id');

  // Create the in-progress draft once we have a resolved questionnaire + patient.
  useEffect(function() {
    if (!questionnaire || !patientId) {
      return;
    }
    // Guard against duplicate creation (React double-invoke / re-renders) and
    // re-create when the resolved questionnaire changes.
    const draftKey = canonicalId + '|' + (existingResponseId || 'new');
    if (creatingForKeyRef.current === draftKey) {
      return;
    }
    creatingForKeyRef.current = draftKey;

    // Reopen an existing response rather than creating another draft.
    if (existingResponseId) {
      setDraftResponse(null);
      setDraftId(null);
      setDraftError(null);
      Meteor.rpc('questionnaireResponses.get', { questionnaireResponseId: existingResponseId })
        .then(function(existing) {
          // Wrong-patient guard: never show one patient's response under another.
          if (get(existing, 'subject.reference') !== 'Patient/' + patientId) {
            console.warn('[SurveyPage] Response subject does not match the selected patient; not opening it');
            setDraftError('This response belongs to a different patient than the one selected.');
            return;
          }
          const boundTo = String(get(existing, 'questionnaire', '')).split('|')[0];
          if (boundTo !== get(questionnaire, 'url') && boundTo !== get(questionnaire, 'id')) {
            console.warn('[SurveyPage] Response is bound to a different questionnaire:', boundTo);
            setDraftError('This response was recorded on a different form.');
            return;
          }
          console.log('[SurveyPage] Reopened QuestionnaireResponse:', existing._id, 'status:', existing.status);
          setDraftResponse(existing);
          setDraftId(existing._id);
        })
        .catch(function(error) {
          console.error('[SurveyPage] Failed to load QuestionnaireResponse:', error);
          setDraftError(error.reason || error.message || 'Failed to load the response');
          creatingForKeyRef.current = null; // allow retry
        });
      return;
    }

    let draft = ResponseUtils.initializeResponse(questionnaire, {
      subject: {
        reference: 'Patient/' + patientId,
        display: get(patient, 'name[0].text', get(patient, 'name[0].family', ''))
      },
      author: Meteor.userId() ? { reference: 'Practitioner/' + Meteor.userId() } : undefined
    });

    // Contextual defaults: FHIR item.initial + allowlisted initialExpression
    // (today()/now(), %patient demographics). Deterministic — no AI chip.
    const defaults = SmartDefaults.computeDefaults(questionnaire, { patient: patient });
    defaults.forEach(function(answer) {
      draft = ResponseUtils.updateAnswer(draft, answer.linkId, answer.value, answer.type);
    });
    if (defaults.length > 0) {
      console.log('[SurveyPage] Applied ' + defaults.length + ' contextual default(s)');
    }
    draft._id = draft.id;

    setDraftResponse(draft);
    setDraftId(null);
    setDraftError(null);

    Meteor.rpc('questionnaireResponses.create', draft)
      .then(function(newId) {
        console.log('[SurveyPage] Created in-progress QuestionnaireResponse:', newId);
        setDraftId(newId || draft._id);
      })
      .catch(function(error) {
        console.error('[SurveyPage] Failed to create draft QuestionnaireResponse:', error);
        setDraftError(error.reason || error.message || 'Failed to create response');
        creatingForKeyRef.current = null; // allow retry
      });
  }, [canonicalId, patientId, questionnaire, patient, existingResponseId]);

  // Persist edits (autosave) against the draft.
  // Only an in-progress response is editable; a reopened completed (or
  // otherwise finalized) response is shown read-only and never written back.
  const readOnly = Boolean(existingResponseId) && get(draftResponse, 'status') !== 'in-progress';

  const handleSave = async function(response) {
    if (!draftId || readOnly) return;
    await Meteor.rpc('questionnaireResponses.update', {
      questionnaireResponseId: draftId,
      questionnaireResponseData: {
        ...response,
        status: 'in-progress'
      }
    });
  };

  // Finalize the response on submit.
  const handleSubmit = async function(response /* , trackingData */) {
    if (!draftId) {
      throw new Meteor.Error('no-draft', 'No draft response to submit');
    }
    if (readOnly) {
      throw new Meteor.Error('read-only', 'This response is already finalized and cannot be resubmitted');
    }
    await Meteor.rpc('questionnaireResponses.update', {
      questionnaireResponseId: draftId,
      questionnaireResponseData: {
        ...response,
        status: 'completed'
      }
    });
    console.log('[SurveyPage] Submitted QuestionnaireResponse:', draftId);
  };

  const handleCancel = function() {
    navigate(exitPath);
  };

  // Smart Assistant — fold reviewed AI-suggested answers into the draft, persist,
  // and remount the form (key bump) so it re-initializes from the new draft.
  const handlePrefilled = function(answers, meta) {
    if (!Array.isArray(answers) || answers.length === 0 || !draftResponse) {
      return;
    }
    let updated = draftResponse;
    answers.forEach(function(answer) {
      updated = ResponseUtils.updateAnswer(updated, answer.linkId, answer.value, answer.type);
    });
    setDraftResponse(updated);
    setAiLinkIds(function(prev) {
      const merged = prev.slice();
      answers.forEach(function(answer) {
        if (merged.indexOf(answer.linkId) === -1) { merged.push(answer.linkId); }
      });
      return merged;
    });
    setLastAssistantSummary({
      count: answers.length,
      provider: get(meta, 'provider', ''),
      model: get(meta, 'model', '')
    });
    setPrefillVersion(function(v) { return v + 1; });
    if (draftId) {
      handleSave(updated).catch(function(error) {
        console.warn('[SurveyPage] Failed to persist prefilled answers:', error.reason || error.message);
      });
    }
  };

  // ---- Render states -------------------------------------------------------

  function shell(children) {
    return (
      <Box sx={{ bgcolor: pageBgColor, minHeight: '100vh' }}>
        <Container maxWidth="lg" sx={{ pt: 4, pb: 4 }}>
          {children}
        </Container>
      </Box>
    );
  }

  // Patient required (PROMIS-10 and friends are patient-scoped)
  if (!patient || !patientId) {
    return shell(
      <Alert severity="warning">
        <AlertTitle>No patient selected</AlertTitle>
        Please select a patient from the sidebar before taking a survey.
      </Alert>
    );
  }

  // Wait for questionnaires to load before deciding it is missing
  if (!questionnaire && stillResolving) {
    return shell(
      <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '300px' }}>
        <CircularProgress />
      </Box>
    );
  }

  // Resolved nothing
  if (!questionnaire) {
    return shell(
      <Alert severity="error">
        <AlertTitle>Questionnaire not found</AlertTitle>
        Could not resolve a questionnaire for "{String(requestedKey)}". Load the
        connectathon data (PACIO &rarr; Load Connectathon Data) or check
        Meteor.settings.public.survey.questionnaire.
      </Alert>
    );
  }

  // Draft creation error
  if (draftError) {
    return shell(
      <Alert severity="error">
        <AlertTitle>{existingResponseId ? 'Could not open the response' : 'Could not start the survey'}</AlertTitle>
        {draftError}
      </Alert>
    );
  }

  // Creating the draft
  if (!draftId || !draftResponse) {
    return shell(
      <Box sx={{ textAlign: 'center', py: 8 }}>
        <CircularProgress />
        <Typography variant="body2" sx={{ mt: 2, color: cardTextColor }}>
          Preparing {get(questionnaire, 'title', 'survey')}&hellip;
        </Typography>
      </Box>
    );
  }

  const smartAssistantButton = !readOnly ? (
    <Button
      id="smartAssistantButton"
      fullWidth
      variant="outlined"
      startIcon={<AutoAwesomeIcon sx={{ fontSize: 16 }} />}
      onClick={function() { setAssistantOpen(true); }}
      sx={{
        py: 1.1,
        px: 2,
        borderRadius: 0,
        fontFamily: 'var(--mono)',
        fontSize: '11px',
        fontWeight: 600,
        letterSpacing: '0.16em',
        textTransform: 'uppercase',
        color: 'var(--ink)',
        bgcolor: 'var(--panel)',
        borderColor: 'var(--accent)',
        '&:hover': {
          borderColor: 'var(--accent)',
          bgcolor: 'color-mix(in srgb, var(--accent) 10%, var(--panel))'
        }
      }}
    >
      SMART ASSISTANT
    </Button>
  ) : null;

  return (
    <Box sx={{ bgcolor: pageBgColor, minHeight: '100vh' }}>
      <Container maxWidth="lg" sx={{ pt: 4, pb: 4 }}>
        {readOnly ? (
          <Alert
            id="surveyReadOnlyNotice"
            severity="info"
            sx={{ mb: 2 }}
            action={<Button id="surveyBackButton" color="inherit" size="small" onClick={handleCancel}>Back</Button>}
          >
            This response is {String(get(draftResponse, 'status', 'finalized'))} and is shown read-only.
          </Alert>
        ) : lastAssistantSummary ? (
          <Alert
            id="surveySmartAssistantNotice"
            severity="info"
            icon={<AutoAwesomeIcon fontSize="inherit" />}
            sx={{ mb: 2 }}
            onClose={function() { setLastAssistantSummary(null); }}
          >
            Smart Assistant applied {lastAssistantSummary.count} suggested {lastAssistantSummary.count === 1 ? 'answer' : 'answers'} from the IPS summary. Review AI-marked fields before submitting.
          </Alert>
        ) : null}
        <QuestionnaireForm
          key={'prefill-' + prefillVersion}
          questionnaire={questionnaire}
          questionnaireResponse={draftResponse}
          aiFilledLinkIds={aiLinkIds}
          sidebarAction={smartAssistantButton}
          onSave={handleSave}
          onSubmit={handleSubmit}
          onCancel={handleCancel}
          showProgress={true}
          showSidebar={true}
          enableTracking={true}
          autoSave={!readOnly}
          readOnly={readOnly}
          isDark={isDark}
          cardBgColor={cardBgColor}
          cardTextColor={cardTextColor}
          paperBgColor={paperBgColor}
          borderColor={borderColor}
          thankYouPage={{
            show: true,
            message: `Thank you for completing the ${get(questionnaire, 'title', 'survey')}`,
            redirectUrl: exitPath,
            redirectDelay: 3000
          }}
        />
        {!readOnly && (
          <SmartAssistantModal
            open={assistantOpen}
            onClose={function() { setAssistantOpen(false); }}
            questionnaire={questionnaire}
            patient={patient}
            patientId={patientId}
            onApplyAnswers={handlePrefilled}
            onOpenIps={function() {
              setAssistantOpen(false);
              navigate('/international-patient-summary');
            }}
          />
        )}
      </Container>
    </Box>
  );
}
