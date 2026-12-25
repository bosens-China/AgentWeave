import { describe, expect, it } from 'vitest'
import {
  BUILTIN_COMPILE_SPECS,
  CURSOR_ALLOWED_MANIFEST_FIELDS,
  compilePlugin,
  decodeBase64,
  encodeBase64,
  encodeJson,
  extractPluginSource,
  readPluginSource,
  type CoreTree,
} from '../index.js'
import {
  CURSOR_ALLOWED_MANIFEST_FIELDS as ADAPTER_CURSOR_ALLOWED_MANIFEST_FIELDS,
  OWNERSHIP_FILE,
  buildPiPackageTree,
  cursorAdapter,
  type PluginResource,
} from '@agentweave/adapters'

describe('Cursor manifest allowlist and Pi package.json.files slimming', () => {
  describe('Cursor manifest field allowlist', () => {
    it('wires CURSOR_ALLOWED_MANIFEST_FIELDS on cursorAdapter and BUILTIN_COMPILE_SPECS.cursor', () => {
      expect(CURSOR_ALLOWED_MANIFEST_FIELDS).toEqual(
        ADAPTER_CURSOR_ALLOWED_MANIFEST_FIELDS,
      )
      expect(cursorAdapter.build?.pluginSpec?.allowedManifestFields).toEqual(
        CURSOR_ALLOWED_MANIFEST_FIELDS,
      )
      expect(BUILTIN_COMPILE_SPECS.cursor.allowedManifestFields).toEqual(
        CURSOR_ALLOWED_MANIFEST_FIELDS,
      )
      expect(CURSOR_ALLOWED_MANIFEST_FIELDS).not.toContain('interface')
      expect(CURSOR_ALLOWED_MANIFEST_FIELDS).not.toContain('extensions')
    })

    it('consumes redundant root/overlay manifests bidirectionally without leaking into platform overlays', () => {
      const codexWithPlaceholderRoot: CoreTree = {
        files: {
          'plugin.json': encodeJson({
            name: 'ponytail',
            version: '0.0.1-placeholder',
            description: 'Wrong placeholder',
            forbiddenField: 'must-not-override',
          }),
          '.codex-plugin/plugin.json': encodeJson({
            name: 'ponytail',
            version: '5.4.0',
            description: 'Real Codex metadata',
            skills: './skills/',
          }),
          'skills/ponytail/SKILL.md': encodeBase64(
            '---\nname: ponytail\ndescription: Lazy mode\n---\nKeep it short.\n',
          ),
        },
      }
      const extractedCodex = extractPluginSource(
        codexWithPlaceholderRoot,
        'codex',
      )
      expect(
        extractedCodex.platforms.codex?.files?.['plugin.json'],
      ).toBeUndefined()
      const codexOut = compilePlugin(
        extractedCodex,
        BUILTIN_COMPILE_SPECS.codex,
      )
      const compiledCodexManifest = JSON.parse(
        decodeBase64(codexOut.tree.files['plugin.json']),
      )
      expect(compiledCodexManifest.version).toBe('5.4.0')
      expect(compiledCodexManifest.description).toBe('Real Codex metadata')
      expect(compiledCodexManifest.forbiddenField).toBeUndefined()

      const antigravityWithLegacyOverlay: CoreTree = {
        files: {
          'plugin.json': encodeJson({
            name: 'agy-demo',
            version: '2.0.0',
            description: 'Current Antigravity',
          }),
          '.antigravity-plugin/plugin.json': encodeJson({
            name: 'agy-demo',
            version: '1.0.0',
            description: 'Legacy Antigravity',
          }),
          'skills/demo/SKILL.md': encodeBase64(
            '---\nname: demo\ndescription: Demo\n---\nDemo.\n',
          ),
        },
      }
      const extractedAgy = extractPluginSource(
        antigravityWithLegacyOverlay,
        'antigravity',
      )
      expect(
        extractedAgy.platforms.antigravity?.files?.[
          '.antigravity-plugin/plugin.json'
        ],
      ).toBeUndefined()
      expect(extractedAgy.meta.version).toBe('2.0.0')
    })

    it('strips Codex-private interface (composerIcon/capabilities) and extensions when compiling to Cursor', () => {
      const codexLegacyTree: CoreTree = {
        files: {
          '.codex-plugin/plugin.json': encodeJson({
            name: 'ponytail',
            version: '5.4.0',
            description: 'Lazy senior dev mode.',
            author: { name: 'Dietrich Gebert', url: 'https://example.test' },
            homepage: 'https://example.test/ponytail',
            repository: 'https://github.com/example/ponytail',
            license: 'MIT',
            keywords: ['yagni', 'minimalism'],
            skills: './skills/',
            hooks: './hooks/claude-codex-hooks.json',
            interface: {
              displayName: 'Ponytail',
              shortDescription: 'Lazy senior developer mode',
              category: 'Productivity',
              capabilities: ['Instructions', 'Lifecycle hooks'],
              composerIcon: './assets/codex-icon.png',
              brandColor: '#111111',
              defaultPrompt: ['Use Ponytail mode'],
            },
          }),
          'skills/ponytail/SKILL.md': encodeBase64(
            '---\nname: ponytail\ndescription: Lazy mode\n---\nKeep it short.\n',
          ),
          '.cursor/rules/ponytail.mdc': encodeBase64(
            '---\nalwaysApply: true\n---\nStay minimal.\n',
          ),
        },
      }

      const extracted = extractPluginSource(codexLegacyTree, 'codex')
      const cursorOut = compilePlugin(extracted, BUILTIN_COMPILE_SPECS.cursor)
      const cursorManifest = JSON.parse(
        decodeBase64(cursorOut.tree.files['.cursor-plugin/plugin.json']),
      )

      expect(cursorManifest).toEqual({
        name: 'ponytail',
        version: '5.4.0',
        description: 'Lazy senior dev mode.',
        displayName: 'Ponytail',
        author: { name: 'Dietrich Gebert', url: 'https://example.test' },
        homepage: 'https://example.test/ponytail',
        repository: 'https://github.com/example/ponytail',
        license: 'MIT',
        keywords: ['yagni', 'minimalism'],
        skills: './skills/',
      })
      expect(cursorManifest.interface).toBeUndefined()
      expect(cursorManifest.extensions).toBeUndefined()
      expect(cursorManifest.hooks).toBeUndefined()
      expect(cursorManifest.suggestedPrompts).toBeUndefined()
      expect(cursorManifest.category).toBeUndefined()
    })

    it('strips Codex v1.1 extensions and arbitrary extra fields when compiling to Cursor while keeping logo', () => {
      const source = readPluginSource({
        files: {
          'plugin.json': encodeJson({
            name: 'portable-kit',
            version: '1.2.0',
            description: 'Portable kit',
            displayName: 'Portable Kit',
            logo: './assets/logo.svg',
            category: 'DevTools',
            suggestedPrompts: ['Run check'],
            extensions: {
              'com.openai': {
                interface: { composerIcon: './assets/codex-icon.png' },
                customFlag: true,
              },
            },
            interface: { composerIcon: './assets/codex-icon.png' },
            unknownExtraField: 'must-not-leak',
          }),
          'skills/check/SKILL.md': encodeBase64(
            '---\nname: check\ndescription: Check\n---\nCheck.\n',
          ),
        },
      })

      const cursorOut = compilePlugin(source, BUILTIN_COMPILE_SPECS.cursor)
      const cursorManifest = JSON.parse(
        decodeBase64(cursorOut.tree.files['.cursor-plugin/plugin.json']),
      )

      expect(cursorManifest).toEqual({
        name: 'portable-kit',
        version: '1.2.0',
        description: 'Portable kit',
        displayName: 'Portable Kit',
        logo: './assets/logo.svg',
        skills: './skills/',
      })
      expect(cursorManifest.interface).toBeUndefined()
      expect(cursorManifest.extensions).toBeUndefined()
      expect(cursorManifest.unknownExtraField).toBeUndefined()
    })
  })

  describe('Pi native package slimming via package.json.files', () => {
    it('slims multi-platform native Pi packages by package.json.files allowlist and ! exclusions', () => {
      const resource: PluginResource = {
        kind: 'plugin',
        id: 'ponytail',
        name: 'ponytail',
        files: {
          [OWNERSHIP_FILE]: encodeJson({ id: 'ponytail' }),
          'package.json': encodeJson({
            name: '@example/ponytail',
            version: '5.4.0',
            keywords: ['pi-package'],
            files: [
              'AGENTS.md',
              'hooks/',
              'skills/',
              'pi-extension/',
              '!pi-extension/test/',
              'scripts/cursor-hooks.js',
              'LICENSE',
            ],
            pi: {
              extensions: ['./pi-extension/index.js'],
              skills: ['./skills'],
            },
          }),
          'AGENTS.md': encodeBase64('# Ponytail\n'),
          LICENSE: encodeBase64('MIT\n'),
          'hooks/ponytail-config.js': encodeBase64('export const cfg = 1\n'),
          'skills/ponytail/SKILL.md': encodeBase64(
            '---\nname: ponytail\ndescription: Lazy mode\n---\nStay short.\n',
          ),
          'pi-extension/index.js': encodeBase64(
            'export default function () {}\n',
          ),
          'pi-extension/test/index.test.js': encodeBase64('test("skip")\n'),
          'scripts/cursor-hooks.js': encodeBase64('#!/usr/bin/env node\n'),
          'scripts/dev-only.js': encodeBase64('#!/usr/bin/env node\n'),
          'assets/screenshot-01.png': encodeBase64('fake-binary-screenshot'),
          'tests/unit.test.js': encodeBase64('test("repo")\n'),
          'benchmarks/bench.js': encodeBase64('bench()\n'),
          'docs/guide.md': encodeBase64('# Docs\n'),
          '.claude-plugin/plugin.json': encodeJson({ name: 'ponytail' }),
          '.codex-plugin/plugin.json': encodeJson({ name: 'ponytail' }),
        },
        modes: {
          'scripts/cursor-hooks.js': 0o755,
          'scripts/dev-only.js': 0o755,
        },
      }

      const built = buildPiPackageTree(resource)
      expect(built).not.toBeNull()
      expect(Object.keys(built!.tree.files).sort()).toEqual([
        'AGENTS.md',
        'LICENSE',
        'hooks/ponytail-config.js',
        'package.json',
        'pi-extension/index.js',
        'scripts/cursor-hooks.js',
        'skills/ponytail/SKILL.md',
      ])
      expect(built!.tree.modes).toEqual({
        'scripts/cursor-hooks.js': 0o755,
      })
      expect(built!.skillComponents.map((s) => s.id)).toEqual(['ponytail'])
    })

    it('always preserves package.json and package.json.pi declared paths as fallback while honoring ! exclusions and re-includes', () => {
      const resource: PluginResource = {
        kind: 'plugin',
        id: 'fallback-pi',
        name: 'fallback-pi',
        files: {
          'package.json': encodeJson({
            name: 'fallback-pi',
            version: '1.0.0',
            files: [
              'hooks/',
              '!pi-extension/test/',
              'pi-extension/test/fixture.json',
              '!prompts/**/*.draft.md',
            ],
            pi: {
              extensions: ['./pi-extension'],
              skills: ['./skills'],
              prompts: ['./prompts'],
              themes: ['./themes/dark.json'],
            },
          }),
          'hooks/shared.js': encodeBase64('export const h = 1\n'),
          'pi-extension/index.js': encodeBase64('export default 1\n'),
          'pi-extension/lib/util.js': encodeBase64('export const u = 1\n'),
          'pi-extension/test/unit.test.js': encodeBase64('test()\n'),
          'pi-extension/test/fixture.json': encodeJson({ ok: true }),
          'skills/demo/SKILL.md': encodeBase64(
            '---\nname: demo\ndescription: Demo\n---\nDemo.\n',
          ),
          'prompts/review.md': encodeBase64('Review prompt\n'),
          'prompts/wip/foo.draft.md': encodeBase64('Draft\n'),
          'themes/dark.json': encodeJson({ mode: 'dark' }),
          'themes/unused.json': encodeJson({ mode: 'light' }),
          'assets/huge.png': encodeBase64('huge'),
        },
      }

      const built = buildPiPackageTree(resource)
      expect(built).not.toBeNull()
      expect(Object.keys(built!.tree.files).sort()).toEqual([
        'hooks/shared.js',
        'package.json',
        'pi-extension/index.js',
        'pi-extension/lib/util.js',
        'pi-extension/test/fixture.json',
        'prompts/review.md',
        'skills/demo/SKILL.md',
        'themes/dark.json',
      ])
    })

    it('keeps full package contents when package.json does not declare a non-empty files array', () => {
      const resource: PluginResource = {
        kind: 'plugin',
        id: 'plain-pi',
        name: 'plain-pi',
        files: {
          'package.json': encodeJson({
            name: 'plain-pi',
            version: '1.0.0',
            pi: {
              extensions: ['./pi-extension/index.js'],
              skills: ['./skills'],
            },
          }),
          'pi-extension/index.js': encodeBase64('export default 1\n'),
          'skills/demo/SKILL.md': encodeBase64(
            '---\nname: demo\ndescription: Demo\n---\nDemo.\n',
          ),
          'README.md': encodeBase64('# Plain\n'),
        },
      }

      const built = buildPiPackageTree(resource)
      expect(built).not.toBeNull()
      expect(Object.keys(built!.tree.files).sort()).toEqual([
        'README.md',
        'package.json',
        'pi-extension/index.js',
        'skills/demo/SKILL.md',
      ])
    })

    it('handles Windows backslashes, sibling prefix dirs, regex special chars, collapsed **/**/, and ! negations inside pi.*', () => {
      const resource: PluginResource = {
        kind: 'plugin',
        id: 'edge-pi',
        name: 'edge-pi',
        files: {
          'package.json': encodeJson({
            name: 'edge-pi',
            version: '1.0.0',
            files: [
              'pi',
              '.\\ext\\[id]+(v1)$2.js',
              'ext/*[id]+(v1)$2.js',
              'deep/**/**/**/**/**/**/**/target.js',
              '!/./pi//ignored\\skip.js',
              'skills/',
              '!skills/demo/dev-only.sh',
            ],
            pi: {
              extensions: ['./pi-extension', '!./pi-extension/test/**'],
              skills: ['./skills'],
            },
          }),
          'pi/index.js': encodeBase64('export const a = 1\n'),
          'pi/ignored/skip.js': encodeBase64('skip\n'),
          'pi-extension/index.js': encodeBase64('export default 1\n'),
          'pi-extension/test/unit.test.js': encodeBase64('test()\n'),
          'pi-extension-extra/index.js': encodeBase64('unrelated\n'),
          'ext/[id]+(v1)$2.js': encodeBase64('exact\n'),
          'ext/pre-[id]+(v1)$2.js': encodeBase64('glob\n'),
          'ext/pre-i(v1)$2.js': encodeBase64('non-match\n'),
          'deep/a/b/c/d/e/f/g/h/i/j/k/target.js': encodeBase64('found\n'),
          'deep/a/b/c/d/e/f/g/h/i/j/k/other.js': encodeBase64('nope\n'),
          'skills/demo/SKILL.md': encodeBase64(
            '---\nname: demo\ndescription: Demo\n---\nDemo.\n',
          ),
          'skills/demo/dev-only.sh': encodeBase64('#!/bin/sh\n'),
        },
        modes: {
          'skills/demo/dev-only.sh': 0o755,
        },
        components: [
          {
            kind: 'skill',
            id: 'demo',
            name: 'demo',
            files: {
              'SKILL.md': encodeBase64(
                '---\nname: demo\ndescription: Demo\n---\nDemo.\n',
              ),
              'dev-only.sh': encodeBase64('#!/bin/sh\n'),
            },
            modes: {
              'dev-only.sh': 0o755,
            },
          },
        ],
      }

      const start = Date.now()
      const built = buildPiPackageTree(resource)
      expect(Date.now() - start).toBeLessThan(1000)
      expect(built).not.toBeNull()
      expect(Object.keys(built!.tree.files).sort()).toEqual([
        'deep/a/b/c/d/e/f/g/h/i/j/k/target.js',
        'ext/[id]+(v1)$2.js',
        'ext/pre-[id]+(v1)$2.js',
        'package.json',
        'pi-extension/index.js',
        'pi/index.js',
        'skills/demo/SKILL.md',
      ])
      // skillComponents must store the pruned files/modes matching the output tree
      expect(built!.skillComponents).toEqual([
        {
          kind: 'skill',
          id: 'demo',
          name: 'demo',
          files: {
            'SKILL.md': resource.files!['skills/demo/SKILL.md'],
          },
        },
      ])
    })

    it('treats legacy .antigravity-plugin/plugin.json with plain ESM package.json as non-Pi plugin', () => {
      const resource: PluginResource = {
        kind: 'plugin',
        id: 'legacy-agy',
        name: 'legacy-agy',
        files: {
          '.antigravity-plugin/plugin.json': encodeJson({
            name: 'legacy-agy',
            version: '1.0.0',
          }),
          'package.json': encodeJson({
            name: 'legacy-agy-helper',
            type: 'module',
          }),
          'skills/demo/SKILL.md': encodeBase64(
            '---\nname: demo\ndescription: Demo\n---\nDemo.\n',
          ),
        },
        components: [
          {
            kind: 'skill',
            id: 'demo',
            name: 'demo',
            files: {
              'SKILL.md': encodeBase64(
                '---\nname: demo\ndescription: Demo\n---\nDemo.\n',
              ),
            },
          },
        ],
      }

      const built = buildPiPackageTree(resource)
      expect(built).not.toBeNull()
      const pkg = JSON.parse(decodeBase64(built!.tree.files['package.json']))
      expect(pkg.pi).toEqual({ skills: ['./skills'] })
      expect(pkg.keywords).toEqual(['pi-package'])
    })
  })
})
