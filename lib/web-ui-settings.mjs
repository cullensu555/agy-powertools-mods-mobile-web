// 手机网页端设置投影与默认值（零依赖 Powertools 源码，可独立校验与归一化）。
//
// 安全边界：
//   1. 明确列举展示设置，不随桌面设置新增字段扩大公开范围。
//   2. 网页宿主没有独立文件快照，为避免在未修改上游 native-client.js 的前提下触发
//      连带回退工作区文件的风险，messageEdit 统一锁定为 false。
//   3. 网页端写入的设置仅保存在本插件自己的 plugin_data 目录，绝不修改 Powertools 的 settings.json。

export const SUPPORTED_LANGUAGES = Object.freeze([
  'zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'ru', 'vi', 'pt-BR', 'tr', 'th',
]);
export const CURRENCIES = Object.freeze(['USD', 'CNY', 'EUR', 'GBP', 'JPY', 'KRW', 'HKD', 'TWD', 'SGD']);
export const OVERVIEW_RANGE_OPTIONS = Object.freeze(['weeklyQuota', 'today', '24h', 'yesterday', 'week', 'month', '30d', 'all']);
export const PRICING_MODES = Object.freeze(['standard', 'promo']);
export const TOKEN_UNITS = Object.freeze(['compact', 'zh']);
export const USER_BUBBLE_PRESETS = Object.freeze(['accent', 'slate', 'ocean', 'sage', 'sand', 'plum', 'custom']);
export const WORKING_BEAM_PALETTES = Object.freeze(['gemini', 'aurora', 'colorful', 'neon', 'accent', 'quota']);
export const SIDEBAR_BEAM_PALETTES = Object.freeze(['sync', 'gemini', 'aurora', 'colorful', 'neon', 'accent']);
export const SIDEBAR_BEAM_STYLES = Object.freeze(['sweep', 'pulse-inner', 'pulse-outside']);
export const COMPOSER_INDICATOR_TONES = Object.freeze(['semantic', 'muted']);
export const COMPOSER_HALO_TONES = Object.freeze(['semantic', 'monochrome']);
export const THINKING_DISPLAY_MODES = Object.freeze(['replace', 'bilingual']);
export const THINKING_TRIGGER_MODES = Object.freeze(['auto', 'manual']);
export const ANIMATION_FPS_OPTIONS = Object.freeze([0, 15, 24, 30, 45, 60]);
export const AUTO_COLLAPSE_MCP_MODES = Object.freeze(['done', 'always']);
export const ACCOUNT_VIEW_MODES = Object.freeze(['list', 'card']);
export const ACCOUNT_QUOTA_WINDOWS = Object.freeze(['5h', 'weekly']);
export const CUSTOM_CSS_THEME_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

export const DEFAULT_WEB_SETTINGS = Object.freeze({
  enabled: true,
  includeCliUsage: true,
  animationFps: 0,
  pasteCollapse: false,
  pasteCollapseThreshold: 2000,
  sidebarTitleContext: false,
  sidebarHideLocalMachine: false,
  confirmArchive: false,
  autoExpandThinking: false,
  autoCollapseMcpTools: false,
  autoCollapseMcpMode: 'done',
  customFont: '',
  customFontWeight: 0,
  compact: true,
  userBubbleTint: false,
  userBubblePreset: 'accent',
  userBubbleColor: '#2F75C3',
  userBubbleStrength: 20,
  contextRing: true,
  speedStats: true,
  composerIndicatorTone: 'semantic',
  composerIndicatorCompact: false,
  composerHideVoiceButton: false,
  timing: true,
  toolDetails: true,
  turnMeta: false,
  progress: true,
  progressOrb: true,
  titlebarQuickPanel: false,
  composerWorkingBeam: false,
  composerWorkingBeamPalette: 'gemini',
  composerWorkingBeamSpeed: 100,
  composerWorkingBeamThickness: 100,
  sidebarRunningBeam: false,
  sidebarRunningBeamPalette: 'sync',
  sidebarRunningBeamStyle: 'sweep',
  sidebarRunningBeamSpeed: 100,
  sidebarHideNativeSpinner: true,
  sidebarRunningGroup: false,
  sidebarRunningGroupKeepUnread: false,
  sidebarRunningGroupKeepRead: false,
  keepTurnOutline: true,
  keepOverviewOpen: true,
  pinOverview: false,
  language: 'zh-CN',
  localizeHostUi: true,
  overviewRange: 'weeklyQuota',
  pricingMode: 'standard',
  tokenUnit: 'compact',
  currency: 'USD',
  sessionContextLimit: false,
  sidebarProjectLimit: 0,
  composerQuota: false,
  composerQuotaWindow: 'auto',
  overviewQuota: false,
  composerQuotaHalo: false,
  composerQuotaHaloWindow: 'auto',
  composerQuotaHaloTone: 'semantic',
  accountViewMode: 'list',
  accountQuotaWindow: '5h',
  hideClaudeQuota: false,
  accountPrivacyMode: false,
  subagentTelemetry: true,
  responseBranch: true,
  betaThinkingTranslate: false,
  betaThinkingDisplay: 'replace',
  betaThinkingTrigger: 'auto',
  betaTranslateTargetLang: '',
  // 继承组（只读跟随桌面端 Powertools 设置，不在网页端改写）
  contextLimit: 0,
  stageUpdates: false,
  efficientIO: false,
  betaThinkingEngine: 'free',
  customCssEnabled: false,
  customCssTheme: 'default',
  includeSafetyMonitor: false,
  includeT3Acp: false,
  includeOrcaAcp: false,
  includeExternalAcp: false,
  syncSharedQuotaPool: false,
});

export const WEB_UI_SETTING_KEYS = Object.freeze([
  'enabled', 'includeCliUsage', 'animationFps', 'pasteCollapse', 'pasteCollapseThreshold',
  'sidebarTitleContext', 'sidebarHideLocalMachine', 'confirmArchive',
  'autoExpandThinking', 'autoCollapseMcpTools', 'autoCollapseMcpMode',
  'customFont', 'customFontWeight', 'compact', 'userBubbleTint', 'userBubblePreset',
  'userBubbleColor', 'userBubbleStrength', 'contextRing', 'speedStats', 'composerIndicatorTone',
  'composerIndicatorCompact', 'composerHideVoiceButton', 'timing', 'toolDetails', 'turnMeta', 'progress',
  'progressOrb', 'titlebarQuickPanel', 'composerWorkingBeam', 'composerWorkingBeamPalette',
  'composerWorkingBeamSpeed', 'composerWorkingBeamThickness', 'sidebarRunningBeam', 'sidebarRunningBeamPalette',
  'sidebarRunningBeamStyle', 'sidebarRunningBeamSpeed', 'sidebarHideNativeSpinner',
  'sidebarRunningGroup', 'sidebarRunningGroupKeepUnread', 'sidebarRunningGroupKeepRead',
  'keepTurnOutline', 'keepOverviewOpen', 'pinOverview', 'language', 'localizeHostUi',
  'overviewRange', 'pricingMode', 'tokenUnit', 'currency', 'sessionContextLimit',
  'sidebarProjectLimit', 'composerQuota', 'composerQuotaWindow', 'overviewQuota',
  'composerQuotaHalo', 'composerQuotaHaloWindow', 'composerQuotaHaloTone',
  'accountViewMode', 'accountQuotaWindow', 'hideClaudeQuota', 'accountPrivacyMode',
  'subagentTelemetry', 'responseBranch',
  'betaThinkingTranslate', 'betaThinkingDisplay', 'betaThinkingTrigger', 'betaTranslateTargetLang',
]);

export const WEB_INHERITED_SETTING_KEYS = Object.freeze([
  'contextLimit', 'stageUpdates', 'efficientIO', 'betaThinkingEngine',
  'customCssEnabled', 'customCssTheme',
  'includeSafetyMonitor', 'includeT3Acp', 'includeOrcaAcp', 'includeExternalAcp',
  'syncSharedQuotaPool',
]);

const READ_ONLY_SETTINGS = Object.freeze({
  messageEdit: false,
  sshCommandPaste: false,
  sidebarFolderDrop: false,
  fileContextMenu: false,
  composerGitBar: false,
  officePreview: false,
  localHtmlPreview: false,
  autoAllow: false,
  taskbarBadge: false,
  macAutoRelaunch: false,
  autoCheckUpdates: false,
  autoInstallUpdates: false,
  multiAccount: false,
  accountSwitcher: false,
  autoSwitchAccount: false,
  proxyEnabled: false,
  syncEnabled: false,
  webdavEnabled: false,
  betaActivityTranslate: false,
  betaSidebarTitleTranslate: false,
  betaComposerPredict: false,
  betaPromptEnhance: false,
  externalSubagents: false,
});

const ENUM_MAP = Object.freeze({
  language: SUPPORTED_LANGUAGES,
  currency: CURRENCIES,
  overviewRange: OVERVIEW_RANGE_OPTIONS,
  pricingMode: PRICING_MODES,
  tokenUnit: TOKEN_UNITS,
  userBubblePreset: USER_BUBBLE_PRESETS,
  composerIndicatorTone: COMPOSER_INDICATOR_TONES,
  composerQuotaWindow: ['auto', '5h', 'weekly', 'both'],
  composerQuotaHaloWindow: ['auto', 'weekly', '5h'],
  composerQuotaHaloTone: COMPOSER_HALO_TONES,
  composerWorkingBeamPalette: WORKING_BEAM_PALETTES,
  sidebarRunningBeamPalette: SIDEBAR_BEAM_PALETTES,
  sidebarRunningBeamStyle: SIDEBAR_BEAM_STYLES,
  betaThinkingDisplay: THINKING_DISPLAY_MODES,
  betaThinkingTrigger: THINKING_TRIGGER_MODES,
  autoCollapseMcpMode: AUTO_COLLAPSE_MCP_MODES,
  accountViewMode: ACCOUNT_VIEW_MODES,
  accountQuotaWindow: ACCOUNT_QUOTA_WINDOWS,
});

const INT_RANGE_MAP = Object.freeze({
  userBubbleStrength: [10, 100],
  composerWorkingBeamSpeed: [25, 200],
  composerWorkingBeamThickness: [25, 200],
  sidebarRunningBeamSpeed: [25, 200],
  pasteCollapseThreshold: [200, 100000],
});

export function normalizeWebSettings(input = {}) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const out = { ...DEFAULT_WEB_SETTINGS };
  for (const key of [...WEB_UI_SETTING_KEYS, ...WEB_INHERITED_SETTING_KEYS]) {
    if (!Object.hasOwn(source, key)) continue;
    const val = source[key];
    if (Object.hasOwn(ENUM_MAP, key)) {
      if (typeof val === 'string' && ENUM_MAP[key].includes(val)) out[key] = val;
    } else if (Object.hasOwn(INT_RANGE_MAP, key)) {
      const [min, max] = INT_RANGE_MAP[key];
      if (Number.isInteger(val) && val >= min && val <= max) out[key] = val;
    } else if (key === 'animationFps') {
      if (typeof val === 'number' && ANIMATION_FPS_OPTIONS.includes(val)) out[key] = val;
    } else if (key === 'sidebarProjectLimit') {
      if (typeof val === 'number' && [0, 1, 2, 3, 4, 5, 10, -1].includes(val)) out[key] = val;
    } else if (key === 'customFontWeight') {
      if (typeof val === 'number' && [0, 300, 400, 500, 600, 700].includes(val)) out[key] = val;
    } else if (key === 'customFont') {
      if (typeof val === 'string' && val.length <= 128 && !/[;{}\\<>\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(val)) out[key] = val.trim();
    } else if (key === 'customCssTheme') {
      if (typeof val === 'string' && CUSTOM_CSS_THEME_ID_RE.test(val.trim())) out[key] = val.trim();
    } else if (key === 'userBubbleColor') {
      if (typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim())) out[key] = val.trim().toUpperCase();
    } else if (key === 'contextLimit') {
      if (Number.isInteger(val) && val >= 0 && val <= 10_000_000) out[key] = val;
    } else if (key === 'betaThinkingEngine') {
      // 网页端遵守伴生插件凭据红线：不读取系统钥匙串，仅保留免费翻译通道。
      if (typeof val === 'string' && ['free', 'ai', 'bing', 'google'].includes(val)) out[key] = 'free';
    } else if (key === 'betaTranslateTargetLang') {
      if (typeof val === 'string' && (val.trim() === '' || SUPPORTED_LANGUAGES.includes(val.trim()))) out[key] = val.trim();
    } else if (typeof DEFAULT_WEB_SETTINGS[key] === 'boolean') {
      if (typeof val === 'boolean') out[key] = val;
    }
  }
  return out;
}

export function publicWebSettings(value = DEFAULT_WEB_SETTINGS) {
  const normalized = normalizeWebSettings(value);
  const keys = [...WEB_UI_SETTING_KEYS, ...WEB_INHERITED_SETTING_KEYS];
  return { ...Object.fromEntries(keys.map(key => [key, normalized[key]])), ...READ_ONLY_SETTINGS };
}
