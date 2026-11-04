/**
 * Display names for the stable provider ids. An unknown id is shown verbatim,
 * so a provider the backend adds later is never renamed or hidden.
 */

const CHAT_PROVIDER_NAMES: Readonly<Record<string, string>> = {
  local: 'Local helper',
  codex: 'Codex',
  codex_cli: 'Codex',
  claude_code: 'Claude',
  opencode_cli: 'OpenCode',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
};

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
