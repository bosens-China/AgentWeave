import { BUILTIN_TARGET_IDS } from '../config.js'

export {
  RESERVED_DOT_DIRS,
  encodeBase64,
  decodeBase64,
  encodeJson,
  subtree,
  splitFrontmatter,
  stripFrontmatter,
  extractCursorRuleDirective,
  stripPlatformRuleDirectives,
  formatCursorRuleDirective,
  formatPortableRuleFrontmatter,
  parsePortableRuleFrontmatter,
  cleanRuleBodyForPlainTarget,
  formatRulesForInstructionBlock,
  toAntigravityRule,
  toCursorRuleMdc,
  toCursorAlwaysApplyMdc,
  compileAgentForTarget,
  compileAgentToCodexToml,
  normalizeAgentToCanonical,
  parseAgentFrontmatter,
  parseCodexAgentToml,
  parseCodexAgentTomlToMarkdown,
  parseStandardHooks,
  compileHooksForTarget,
  extractNativeHooksToStandard,
  type AntigravityCompiledRule,
  type CursorRuleDirective,
  type PortableRuleMeta,
} from './source-common.js'
export { readPluginSource, extractPluginSource } from './source-read.js'
export { serializePluginSource } from './source-write.js'

export function isBuiltinTargetId(
  id: string,
): id is (typeof BUILTIN_TARGET_IDS)[number] {
  return (BUILTIN_TARGET_IDS as readonly string[]).includes(id)
}
