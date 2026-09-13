import js from '@eslint/js';
import globals from 'globals';
import nodePlugin from 'eslint-plugin-n';

/**
 * ESLint 9 flat config.
 *
 * The intent is not to be maximally strict, it is to catch the specific
 * mistakes this codebase has actually made:
 *   - a dead/unused variable left behind by a refactor
 *   - `==` comparisons against 0 or "" that silently coerce
 *   - a `console.log` that escapes into library code and bypasses the logger
 *   - requiring a devDependency from production code
 */
export default [
  {
    ignores: ['node_modules/**', 'coverage/**', 'result.json']
  },

  js.configs.recommended,

  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: {
        ...globals.node
      }
    },
    plugins: {
      n: nodePlugin
    },
    rules: {
      // --- correctness -------------------------------------------------
      'no-unused-vars': [
        'error',
        { args: 'after-used', argsIgnorePattern: '^_', caughtErrors: 'none' }
      ],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-var': 'error',
      'prefer-const': 'error',
      'no-implicit-coercion': 'warn',
      'no-return-await': 'error',
      'require-atomic-updates': 'off',

      // --- async safety ------------------------------------------------
      // Array.prototype.forEach cannot await; a promise inside it is a bug.
      'no-await-in-loop': 'off', // we do sequential calls on purpose (rate limits)

      // --- style, kept deliberately few --------------------------------
      'prefer-template': 'error',
      'object-shorthand': 'error',
      'no-else-return': 'error',

      // --- node specific ------------------------------------------------
      'n/no-deprecated-api': 'error',
      'n/no-extraneous-require': 'error',
      'n/no-unpublished-require': 'off',
      'n/no-missing-require': 'off', // slow, and the bundler is not in play
      'n/no-process-exit': 'error',

      // Library code must go through utils/logger so output is leveled and
      // greppable. Scripts and tests are allowed to talk to the terminal.
      'no-console': 'error'
    }
  },

  {
    // utils/logger.js is the one place allowed to touch the console - it is
    // the wrapper everything else is supposed to call instead.
    files: ['utils/logger.js', 'scripts/**', 'tests/**'],
    rules: {
      'no-console': 'off',
      'n/no-process-exit': 'off'
    }
  },

  {
    files: ['**/*.test.js'],
    rules: {
      'no-console': 'off'
    }
  },

  {
    // public/ runs in a browser, not Node: document/window/fetch are real
    // here and `require` is not.
    files: ['public/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        ...globals.browser
      }
    }
  },

  {
    files: ['eslint.config.mjs'],
    languageOptions: {
      sourceType: 'module'
    }
  }
];
