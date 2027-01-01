// npmPackages/byollmk/client.js
//
// Client entry for @node-on-fhir/byollmk.
// Exports the reusable LlmProviderPicker component, WebLLM runner, endpoint
// validator, and model catalog helpers.

import LlmProviderPicker, { DEFAULT_LLM_SELECTION, isLlmSelectionReady } from './client/LlmProviderPicker.jsx';
import {
  detectCachedWebLlmModels,
  isWebLlmModelCached,
  runWebLlmCompletion
} from './client/webllmRunner.js';
import { checkLlmEndpoint, isMetadataAddress } from './lib/llmEndpoint.js';
import {
  CLOUD_PROVIDERS,
  CLOUD_PROVIDER_IDS,
  FALLBACK_MODELS,
  isCloudProvider,
  getCloudProviderMeta,
  inferCloudProviderFromModel,
  destinationUrlForSelection,
  normalizeProviderModels,
  getFallbackModels
} from './lib/modelCatalog.js';
import workflowConfig from './workflow.json';

const DynamicRoutes = [];
const SidebarWorkflows = [];

export {
  DynamicRoutes,
  SidebarWorkflows,
  LlmProviderPicker,
  DEFAULT_LLM_SELECTION,
  isLlmSelectionReady,
  detectCachedWebLlmModels,
  isWebLlmModelCached,
  runWebLlmCompletion,
  checkLlmEndpoint,
  isMetadataAddress,
  CLOUD_PROVIDERS,
  CLOUD_PROVIDER_IDS,
  FALLBACK_MODELS,
  isCloudProvider,
  getCloudProviderMeta,
  inferCloudProviderFromModel,
  destinationUrlForSelection,
  normalizeProviderModels,
  getFallbackModels
};

export default {
  name: workflowConfig.name,
  routes: DynamicRoutes,
  sidebarItems: SidebarWorkflows
};
