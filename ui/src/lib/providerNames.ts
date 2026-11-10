/**
 * Display names, local-provider detection and the settings grouping for the
 * stable provider ids. The backend reports the same names; these are the
 * fallbacks for a record that omits one, and the places the UI decides where a
 * provider belongs. An unknown id is shown verbatim and falls into "Other
 * providers", so a provider the backend adds later is never hidden.
 */

export const LOCAL_PROVIDER_IDS = ['local', 'ollama', 'lmstudio'] as const;

const CHAT_PROVIDER_NAMES: Readonly<Record<string, string>> = {
  local: 'Local Deterministic Helper',
  opencode_go: 'OpenCode Go',
  opencode_zen: 'OpenCode Zen',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google Gemini',
  bedrock: 'Amazon Bedrock',
  vercel: 'Vercel AI Gateway',
  openrouter: 'OpenRouter',
  deepseek: 'DeepSeek',
  xai: 'xAI',
  mistral: 'Mistral',
  groq: 'Groq',
  azure_openai: 'Azure OpenAI',
  together: 'Together AI',
  fireworks: 'Fireworks AI',
  cerebras: 'Cerebras',
  moonshot: 'Moonshot (Kimi)',
  zhipu: 'Z.ai (GLM)',
  qwen: 'Alibaba Qwen',
  minimax: 'MiniMax',
  ollama: 'Ollama (local)',
  lmstudio: 'LM Studio (local)',
};

export interface ProviderGroupDefinition {
  id: string;
  label: string;
  /** The group's provider ids, in display order. */
  providers: readonly string[];
}

/** The settings groups, in the order the screen shows them. */
export const PROVIDER_GROUPS: readonly ProviderGroupDefinition[] = [
  {
    id: 'opencode',
    label: 'OpenCode',
    providers: ['opencode_go', 'opencode_zen'],
  },
  {
    id: 'labs',
    label: 'Model labs',
    providers: [
      'anthropic',
      'openai',
      'google',
      'xai',
      'mistral',
      'deepseek',
      'moonshot',
      'zhipu',
      'qwen',
      'minimax',
    ],
  },
  {
    id: 'gateways',
    label: 'Gateways & clouds',
    providers: [
      'vercel',
      'openrouter',
      'bedrock',
      'azure_openai',
      'together',
      'fireworks',
      'groq',
      'cerebras',
    ],
  },
  {
    id: 'local',
    label: 'On this machine',
    providers: ['local', 'ollama', 'lmstudio'],
  },
];

export const OTHER_PROVIDER_GROUP: ProviderGroupDefinition = {
  id: 'other',
  label: 'Other providers',
  providers: [],
};

/** The group id for a provider; unknown ids go to `other`. */
export function providerGroupId(providerId: string): string {
  for (const group of PROVIDER_GROUPS) {
    if (group.providers.includes(providerId)) return group.id;
  }
  return OTHER_PROVIDER_GROUP.id;
}

/** The display label of the group a provider belongs to. */
export function providerGroupLabel(providerId: string): string {
  return (
    PROVIDER_GROUPS.find((group) => group.providers.includes(providerId))?.label ??
    OTHER_PROVIDER_GROUP.label
  );
}

/** A provider that runs on this machine and never leaves it. */
export function isLocalProviderId(providerId: string): boolean {
  return (LOCAL_PROVIDER_IDS as readonly string[]).includes(providerId);
}

/** The built-in deterministic helper, which needs no key and has no catalogue. */
export function isBuiltinProviderId(providerId: string): boolean {
  return providerId === 'local';
}

const CAD_PROVIDER_NAMES: Readonly<Record<string, string>> = {
  opencascade: 'OpenCascade',
  freecad: 'FreeCAD',
  solidedge: 'Solid Edge',
};

/** The display name of a chat provider id. */
export function providerDisplayName(providerId: string): string {
  return CHAT_PROVIDER_NAMES[providerId] ?? providerId;
}

/** The display name of a CAD provider id. */
export function cadDisplayName(cadProviderId: string): string {
  return CAD_PROVIDER_NAMES[cadProviderId] ?? cadProviderId;
}
