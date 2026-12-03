/**
 * ADR 0016: an unenforced invariant is a type where it can be, a lint rule
 * where it cannot, and never prose.
 *
 * Six rules, deny-by-default, all type-unaware so they are affordable to run
 * on every file write. Each message states the correct alternative and the
 * ADR, in one sentence, because these messages are the only documentation
 * anyone reads at the moment they are about to do the wrong thing.
 *
 * Exemptions are path overrides here and nowhere else — there are no inline
 * escape hatches, and `noInlineConfig` makes that mechanical rather than a
 * promise. The counts are stated in ADR 0016 and asserted by
 * `npm run lint:fixtures`, so a seventh exemption is something a person has to
 * write down.
 */
import js from '@eslint/js'
import type { Linter } from 'eslint'
import tseslint from 'typescript-eslint'

import prettier from 'eslint-config-prettier'
import betterTailwind from 'eslint-plugin-better-tailwindcss'

export type BanId = 'serverFn' | 'dbClient' | 'dayBoundary' | 'drizzleZod' | 'sentry' | 'apiPath'

interface Ban {
  readonly id: BanId
  /** The invariant, as ADR 0016's table states it. */
  readonly invariant: string
  readonly message: string
  readonly paths?: readonly { name: string; importNames?: string[] }[]
  readonly patterns?: readonly string[]
  readonly globals?: readonly string[]
  readonly syntax?: readonly string[]
}

export const BANS: readonly Ban[] = [
  {
    id: 'serverFn',
    invariant: 'Queueable writes POST to /api/v1, never a server function',
    message:
      'Queueable writes POST to /api/v1; server functions are for writes that can never be queued (ADR 0007).',
    // Inverted deliberately: lint cannot tell a queueable write from one that
    // can never be queued, so every server function is banned and each legal
    // one is an exemption with a reason.
    //
    // Both specifiers, because an import ban holds only while there is one
    // import path (ADR 0016) — `@tanstack/react-start` re-exports this from
    // `@tanstack/start-client-core`, which is hoisted, resolvable, and what an
    // editor's auto-import will offer.
    paths: [
      { name: '@tanstack/react-start', importNames: ['createServerFn'] },
      { name: '@tanstack/start-client-core', importNames: ['createServerFn'] },
    ],
  },
  {
    id: 'dbClient',
    invariant: 'No database handle except through forOrg',
    message:
      'Reach the database through forOrg in src/db/for-org.ts; a raw handle runs with no app.org_id and quietly returns nothing (ADR 0007).',
    patterns: [
      '**/db/client',
      '**/db/client.*',
      './client',
      './client.*',
      '../client',
      '../client.*',
    ],
    // A static import is not the only way through a door.
    syntax: ['ImportExpression[source.value=/db\\/client(\\.\\w+)?$/]'],
  },
  {
    id: 'dayBoundary',
    invariant: "No day boundary derived outside the organisation's timezone",
    message:
      "A day belongs to the organisation's timezone: take the clock from now() in src/shared/time.ts and the calendar from src/server/time.ts (ADR 0007).",
    globals: ['Date', 'Intl'],
    // The calendar libraries too, and the ones nobody has installed yet: a ban
    // on `Date` that leaves the library sitting in `package.json` reachable
    // just moves the wrong answer one import along.
    patterns: [
      'luxon',
      'luxon/**',
      'date-fns',
      'date-fns/**',
      'dayjs',
      'dayjs/**',
      'temporal-polyfill',
      'temporal-polyfill/**',
    ],
    syntax: [
      'MemberExpression[object.name="Date"][property.name="now"]',
      'MemberExpression[object.name="globalThis"][property.name=/^(Date|Intl)$/]',
      'CallExpression[callee.property.name="toLocaleDateString"]',
      'CallExpression[callee.property.name="toLocaleTimeString"]',
    ],
  },
  {
    id: 'drizzleZod',
    invariant: 'Wire shapes are hand-written Zod',
    message:
      'Wire shapes are hand-written Zod; a generated one teaches the API to mirror the tables, and ADR 0003 says they differ (ADR 0007).',
    patterns: ['drizzle-zod', 'drizzle-zod/**'],
  },
  {
    id: 'sentry',
    invariant: 'No error report bypasses scrubbing',
    message:
      "Report through src/server/observability.ts or its browser twin, which take a volunteer's name and number out before send (ADR 0007).",
    patterns: ['@sentry/*', '@sentry/*/**'],
  },
  {
    id: 'apiPath',
    invariant: 'No unversioned API path',
    message:
      'Call the API through src/shared/api-client.ts; the version in the path is what makes a write replayed from a pocket on Thursday safe (ADR 0007).',
    // The template form as well as the literal: a real path takes parameters,
    // so backticks are the likelier half of the traffic this guards.
    syntax: ['Literal[value=/^\\/api\\//]', 'TemplateElement[value.raw=/^\\/api\\//]'],
  },
]

interface Exemption {
  readonly bans: readonly BanId[]
  readonly files: readonly string[]
  readonly reason: string
}

/**
 * Today: two, two, one, zero, one, one — the counts ADR 0016 states. One entry
 * is one exemption with one reason, and an entry may cover the pair of modules
 * that share a reason.
 */
export const EXEMPTIONS: readonly Exemption[] = [
  {
    bans: ['serverFn'],
    // No file yet: identity lands with Better Auth (ADR 0008). Named rather
    // than globbed, so that the next file under `src/server/auth/` is a
    // decision somebody writes down instead of one this line made for them.
    files: ['src/server/auth/login.ts'],
    reason: 'Signing in is a credential exchange that must never be replayed from a queue.',
  },
  {
    bans: ['serverFn'],
    // No file yet: the admin surface lands with the screens that need it.
    files: ['src/routes/admin/**/*.{ts,tsx}'],
    reason: 'Desktop admin forms are posted from a desk on real connectivity and never queue.',
  },
  {
    bans: ['dbClient'],
    files: ['src/db/for-org.ts'],
    reason: 'forOrg is the sanctioned handle, so it is the one module that may hold the raw one.',
  },
  {
    bans: ['dbClient'],
    // Named rather than globbed, like the login exemption below it: the rest
    // of `src/server/auth/` reaches identity through `forOrg` like everything
    // else, and only the module that hands Better Auth its adapter may not.
    files: ['src/server/auth/auth.ts'],
    reason:
      "Better Auth's three tables carry no org_id and no policy (ADR 0008), and it issues its own queries outside a transaction — a scoped handle would fail closed on every sign-in.",
  },
  {
    bans: ['dayBoundary'],
    files: ['src/server/time.ts', 'src/shared/time.ts'],
    reason:
      "The two time modules: Luxon's IANA arithmetic on the server, and the only Intl constructed for display.",
  },
  {
    bans: ['sentry'],
    files: ['src/server/observability.ts', 'src/shared/observability.browser.ts'],
    reason: 'The two scrubbing wrappers, server and browser; every report passes through them.',
  },
  {
    bans: ['apiPath'],
    files: ['src/shared/api-client.ts', 'src/routes/api.$.ts'],
    reason:
      'The two places the versioned path is written: the typed client that calls it and the file route that mounts it.',
  },
]

/**
 * The six rules, minus the bans a path override lifts.
 *
 * Four of the six share the `no-restricted-imports` rule and two share
 * `no-restricted-syntax`, so an override cannot simply omit what it exempts —
 * a later config that leaves a rule out inherits it. Every rule is therefore
 * restated on every override, `off` where the exemption applies and whole
 * where it does not, so that exempting one ban never quietly lifts another.
 */
export function rulesExcept(exempt: readonly BanId[] = []): Linter.RulesRecord {
  const active = BANS.filter((ban) => !exempt.includes(ban.id))

  const paths = active.flatMap((ban) =>
    (ban.paths ?? []).map((path) => ({ ...path, message: ban.message })),
  )
  const patterns = active
    .filter((ban) => ban.patterns !== undefined)
    .map((ban) => ({ group: [...(ban.patterns ?? [])], message: ban.message }))
  const globals = active.flatMap((ban) =>
    (ban.globals ?? []).map((name) => ({ name, message: ban.message })),
  )
  const syntax = active.flatMap((ban) =>
    (ban.syntax ?? []).map((selector) => ({ selector, message: ban.message })),
  )

  return {
    'no-restricted-imports':
      paths.length > 0 || patterns.length > 0 ? ['error', { paths, patterns }] : 'off',
    'no-restricted-globals': globals.length > 0 ? ['error', ...globals] : 'off',
    'no-restricted-syntax': syntax.length > 0 ? ['error', ...syntax] : 'off',
  }
}

/**
 * The seventh guardrail, and the one that is not an AST selector (ADR 0025).
 *
 * Tailwind has no failure mode for a class it does not know: `text-brnad-500`
 * renders nothing, throws nothing and tests green, and so does
 * `bg-canvas-soft`, which was a real `app.css` token until #63 deleted it.
 * That is the shape ADR 0016 exists for — except the wrong option here is not
 * the more ergonomic one, it is the *indistinguishable* one, which is worse,
 * because nobody chose it.
 *
 * Unlike the six, this rule is not hand-written and does not fail silently: it
 * resolves the real design system out of `entryPoint`, so `bg-surface-soft`
 * and `text-muted-ink` pass on the strength of this repo's own `@theme` rather
 * than a list kept beside it, and a misconfigured `entryPoint` reports the
 * misconfiguration on every class rather than quietly passing them all. It is
 * still fixtured, because deleting this block is silent in exactly the way
 * ADR 0016 describes.
 *
 * `.tsx` only, and no exemptions: a class name is not a thing a `.ts` file
 * writes, and there is no file in this repository allowed a class that does
 * not exist.
 */
export const CLASS_NAMES: Linter.Config = {
  name: 'caballus/class-names',
  files: ['**/*.tsx'],
  plugins: { 'better-tailwindcss': betterTailwind },
  settings: {
    // Read rather than duplicated, so the 72 custom properties #61 transcribed
    // into the `@theme` are the vocabulary this rule checks against.
    'better-tailwindcss': { entryPoint: 'src/styles/tailwind.css' },
  },
  rules: {
    'better-tailwindcss/no-unknown-classes': 'error',
  },
}

export const CORE_BOUNDARY_IMPORT_MESSAGE =
  'Core modules may not import from src/features/*; register a contribution via CoreModuleHost in src/server/composition.ts instead (ADR 0033).'

export const CORE_BOUNDARY_SETTINGS_MESSAGE =
  'Core modules may not branch on specific settings.<feature> flags; register explicit hooks via CoreModuleHost instead (ADR 0033).'

const FEATURE_SETTING_PROPERTIES =
  'orientation_required|release_required|consent_required|medication_authority|leads|weather|supplies|board|attendance|horse_records|urgent_sms'

/**
 * The eighth guardrail (ADR 0033): compiles and lints `src/core/` as strictly
 * feature-blind. Merged onto `rulesExcept()` so every ADR 0016 ban remains
 * active on Core modules.
 */
export const CORE_BOUNDARY: Linter.Config = (() => {
  const base = rulesExcept()
  const baseImport = base['no-restricted-imports'] as
    ['error', { paths: unknown[]; patterns: unknown[] }] | undefined
  const baseSyntax = base['no-restricted-syntax'] as ['error', ...unknown[]] | undefined

  return {
    name: 'caballus/core-boundary',
    files: ['src/core/**/*.ts', 'src/core/**/*.tsx', 'lint-fixtures/core-boundary/**/*.ts'],
    rules: {
      ...base,
      'no-restricted-imports': [
        'error',
        {
          paths: baseImport?.[1].paths ?? [],
          patterns: [
            ...(baseImport?.[1].patterns ?? []),
            {
              group: [
                '**/features',
                '**/features/**',
                '../features',
                '../features/**',
                '../../features',
                '../../features/**',
                '../../../features',
                '../../../features/**',
                '../../../../features',
                '../../../../features/**',
              ],
              message: CORE_BOUNDARY_IMPORT_MESSAGE,
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        ...(baseSyntax ? baseSyntax.slice(1) : []),
        {
          selector: 'ImportExpression[source.value=/features\\//]',
          message: CORE_BOUNDARY_IMPORT_MESSAGE,
        },
        {
          selector: `MemberExpression[object.name="settings"][property.name=/^(${FEATURE_SETTING_PROPERTIES})$/]`,
          message: CORE_BOUNDARY_SETTINGS_MESSAGE,
        },
      ],
    },
  }
})()

/**
 * The guardrails alone. `npm run lint` runs these with everything else; the
 * PostToolUse hook and the fixture check run only these, because the only
 * thing permitted to stop work mid-file is this class of error.
 */
export const guardrails: Linter.Config[] = [
  {
    name: 'caballus/guardrails',
    files: ['**/*.ts', '**/*.tsx'],
    // Stated here rather than inherited, so that the hook and the fixture
    // check — which load these configs alone — parse what they lint.
    languageOptions: {
      parser: tseslint.parser as Linter.Parser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
    },
    linterOptions: {
      // The one way to exempt code is a path override in this file (ADR 0016):
      // a rule that can be silenced in one line is a rule an agent will
      // silence rather than obey.
      noInlineConfig: true,
      reportUnusedDisableDirectives: 'error',
    },
    rules: rulesExcept(),
  },
  ...EXEMPTIONS.map((exemption): Linter.Config => ({
    name: `caballus/exempt: ${exemption.reason}`,
    files: [...exemption.files],
    rules: rulesExcept(exemption.bans),
  })),
  CORE_BOUNDARY,
  CLASS_NAMES,
]

export default [
  {
    ignores: [
      '.output/**',
      '.nitro/**',
      '.tanstack/**',
      'dist/**',
      'node_modules/**',
      // Sibling worktrees the orchestration tooling checks out inside this
      // repo for concurrently-running tickets (already excluded from git via
      // .git/info/exclude, but that file is local and ESLint's file scan
      // does not consult it) — each carries its own tsconfig.json, which
      // otherwise defeats typescript-eslint's tsconfigRootDir inference.
      '.claude/**',
      // Generated by the router; regenerated on every build.
      'src/routeTree.gen.ts',
      // Deliberate violations. `npm run lint:fixtures` is what reads them.
      'lint-fixtures/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // The verify scripts and the hook run on Node, outside the bundle.
    // `Response`, `URL` and `fetch` are Node's own since 18 and are what
    // `serve.mjs` answers `/health` with — declared here, the way `public/sw.js`
    // declares the worker's, rather than the file being exempted from a rule it
    // does not actually break.
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly',
        Buffer: 'readonly',
        console: 'readonly',
        Response: 'readonly',
        URL: 'readonly',
        fetch: 'readonly',
      },
    },
  },
  {
    // The teaching workspace's shared components (docs/learning/assets) run in
    // a browser from a `file://` page, outside the bundle and outside the app.
    // Linted rather than ignored: they are a component library that will grow,
    // and a broken quiz is a lesson that silently teaches nothing.
    files: ['docs/learning/assets/**/*.js'],
    languageOptions: {
      globals: { document: 'readonly', window: 'readonly' },
    },
  },
  {
    // The installable shell's service worker (public/sw.js, ADR 0004, #48)
    // runs in its own worker global scope, served as-is rather than bundled —
    // it is a static asset Vite copies verbatim, not TypeScript, so it is
    // linted with the worker's own globals rather than exempted from the
    // guardrails' `**/*.ts(x)` scope it was never in to begin with.
    files: ['public/sw.js'],
    languageOptions: {
      globals: {
        self: 'readonly',
        caches: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
      },
    },
  },
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  ...guardrails,
  // Last, so it wins: turns off every ESLint stylistic rule Prettier already
  // has an opinion on, so the two never disagree about the same line (#27).
  // None of the configs above set one today — `js.configs.recommended` and
  // `tseslint.configs.recommended` are both semantic — so this has nothing to
  // do yet. It stays last so that stays true if one of them ever does.
  prettier,
] satisfies Linter.Config[]
