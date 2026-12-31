const { defineConfig } = require('@meteorjs/rspack');
const path = require('path');
const WorkflowParserPlugin = require('./workflows/rspack.workflowParser.js');

// Detect CI environment
const isCI = process.env.CI === 'true' || process.env.CIRCLECI === 'true';

// Run workflow parser plugin to generate barrel files BEFORE rspack bundling
// This generates imports/workflows/index.js and loader.js with static imports
const workflowParser = new WorkflowParserPlugin({
  manifestPath: path.resolve(__dirname, 'workflows/workflows.json'),
  outputDir: path.resolve(__dirname, 'imports/workflows'),
  // Also read the workflow list from the settings file: the one named by
  // METEOR_SETTINGS_FILE, or else the one on the `meteor ... --settings`
  // command line that started this build (workflows/workflowSettings.js).
  settingsLookup: 'auto',
  projectRoot: __dirname
});
workflowParser.generate();

/**
 * Rspack configuration for Meteor projects.
 *
 * Provides typed flags on the `Meteor` object, such as:
 * - `Meteor.isClient` / `Meteor.isServer`
 * - `Meteor.isDevelopment` / `Meteor.isProduction`
 * - …and other flags available
 *
 * Use these flags to adjust your build settings based on environment.
 */
module.exports = defineConfig(Meteor => {
  const config = {
    plugins: [],
    // Disable lazy compilation at top level (experiments.lazyCompilation is deprecated in rspack 1.5+)
    // The EventSource endpoint conflicts with Meteor's dev server
    // (returns text/html instead of text/event-stream), causing Cornerstone3D init to fail
    lazyCompilation: false,
    // Rspack 2 changed two parser defaults. Keep the Rspack 1 behaviour:
    //  - exportsPresence: an import of a name the module does not export is
    //    reported, not a build error (several legacy files and npm packages
    //    still have such imports);
    //  - requireAlias: renamed require() calls are still parsed and bundled.
    module: {
      parser: {
        javascript: {
          exportsPresence: 'auto',
          requireAlias: true,
        },
      },
    },
  };

  // Production: do not emit source maps. End users never load *.map files at
  // runtime, but they bloat the deploy bundle (a single 19 MB *.js.map was the
  // largest asset in public/build-chunks) and push the Galaxy upload toward the
  // ~350 MiB compressed limit. Dev keeps the bundler default for debuggability.
  // (If you later want prod stack traces, upload maps privately to your error
  // tracker rather than shipping them in the bundle.)
  if (Meteor.isProduction) {
    config.devtool = false;
  }

  // Client-specific configuration
  if (Meteor.isClient) {
    config.resolve = {
      // Alias for workflow barrel files
      alias: {
        '@workflows': path.resolve(__dirname, 'imports/workflows')
      },
      // Polyfill Node.js core modules for browser
      fallback: {
        "util": require.resolve("util/"),
        "stream": require.resolve("stream-browserify"),
        "buffer": require.resolve("buffer/"),
        "process": require.resolve("process/browser"),
        // Exclude Node.js-only modules that shouldn't be in client bundle
        "path": false,
        "fs": false,
        "zlib": false
      }
    };

    config.plugins.push(
      new (require('@rspack/core').ProvidePlugin)({
        // Absolute path: strict-ESM modules (.mjs, or "type": "module") only
        // resolve fully specified requests, so the bare 'process/browser'
        // fails inside them (react-router 7, @rspack/dev-server 2).
        process: require.resolve('process/browser'),
        Buffer: ['buffer', 'Buffer']
      })
    );

    // Configure output for proper global object handling
    config.output = {
      ...config.output,
      publicPath: '/',
      globalObject: 'self',
      // Disable worker-related outputs since we're not using workers
      workerChunkLoading: false,
    };

    // Configure module rules
    config.module = {
      ...config.module,
      rules: [
        ...(config.module?.rules || []),
        // Handle WASM files as assets
        {
          test: /\.wasm$/,
          type: 'asset/resource',
        },
        // @spz-loader/core is an ESM package whose compiled code references
        // 'process/browser' without a .js extension.  Rspack's strict ESM
        // resolution (fullySpecified: true) rejects that import.  Relaxing
        // the rule for this package lets the existing resolve.fallback for
        // "process" handle it correctly.
        {
          test: /node_modules[\\/]@spz-loader[\\/]/,
          resolve: { fullySpecified: false }
        },
        // Strict-ESM client-side AI/ML deps that reference 'process/browser'
        // without a .js extension: @langchain/* + langsmith + openai
        // (genome-central-redux AI genome chart), and @mlc-ai/web-llm +
        // @xenova/transformers + onnxruntime-web (the mcp workflow's in-browser
        // WebLLM / transformers.js inference). Relax fullySpecified so the existing
        // resolve.fallback for "process" handles it.
        {
          test: /node_modules[\\/](@langchain[\\/]|langsmith[\\/]|openai[\\/]|@mlc-ai[\\/]|@xenova[\\/]|onnxruntime-web[\\/])/,
          resolve: { fullySpecified: false }
        },
        // Browser-side Helia / libp2p / IPFS stack (ipfs-swarm workflow). These
        // strict-ESM packages reference subpath/'process/browser' imports
        // without .js extensions; relax fullySpecified so the existing
        // resolve.fallback handles them. Loaded via dynamic import() so they
        // land in a lazy chunk, not the main bundle.
        {
          test: /node_modules[\\/](helia[\\/]|@helia[\\/]|libp2p[\\/]|@libp2p[\\/]|@chainsafe[\\/]|@multiformats[\\/]|multiformats[\\/]|uint8arrays[\\/]|it-[^\\/]+[\\/]|blockstore-[^\\/]+[\\/]|datastore-[^\\/]+[\\/]|interface-[^\\/]+[\\/])/,
          resolve: { fullySpecified: false }
        },
        // @zxing barcode decoding (implantable-devices add-a-device scanner).
        // ESM build with extensionless internal imports; loaded via dynamic
        // import() so it stays out of the main bundle.
        {
          test: /node_modules[\\/]@zxing[\\/]/,
          resolve: { fullySpecified: false }
        }
      ]
    };

    // Top-level await is stable in Rspack 2 (the experiments flag is gone).
    // Rspack 2 turns asyncWebAssembly on by default; keep it off so the
    // .wasm asset/resource rule above stays the one that handles WASM files.
    config.experiments = {
      ...config.experiments,
      asyncWebAssembly: false,
    };

    // Disable HMR in CI - WebSocket connections can fail in headless Chrome
    // causing the client bundle to not load properly after navigation
    if (isCI) {
      console.log('[rspack] CI detected - disabling HMR + error overlay for stability');
      config.devServer = {
        ...config.devServer,
        hot: false,
        liveReload: false,
        // The dev-server overlay is a full-viewport, max-z-index iframe that
        // intercepts Nightwatch clicks — and a mere compile *warning* triggers it.
        // E2E never wants it (a real error fails tests via broken behavior anyway).
        client: {
          ...(config.devServer && config.devServer.client),
          overlay: false,
        },
      };
    }
  }

  // Server-specific configuration
  //
  // The server bundle targets Node.js (target: 'node' is set by Meteor's base
  // config in @meteorjs/rspack).  Many npm packages (lodash, bluebird, debug,
  // node-forge, axios, mongoose, postcss, tslib, etc.) and project files
  // (FhirDehydrator.js, HipaaLogger.js, LayoutHelpers.js) contain bare
  // references to the `global` object.  Without the two settings below, Rspack
  // cannot resolve those references and the build fails with dozens of
  // "Can't resolve 'global'" errors.
  //
  // The client-side config already handles this by setting
  // output.globalObject = 'self' (line 66).  The server needs the Node.js
  // equivalent plus an explicit polyfill injection.
  if (Meteor.isServer) {
    // Add @workflows alias for server
    config.resolve = config.resolve || {};
    config.resolve.alias = config.resolve.alias || {};
    config.resolve.alias['@workflows'] = path.resolve(__dirname, 'imports/workflows');
    config.resolve.alias['global'] = path.resolve(__dirname, 'workflows', 'rspack.globals.js');

    // @stream-io/node-sdk (a dependency of the optional Stream video provider)
    // has an import() of an optional add-on for OpenAI realtime calls, inside
    // a try/catch. The add-on is not installed and not used, but rspack fails
    // the server build on the unresolved import. `false` resolves it to an
    // empty module; it has no effect when the SDK is not installed.
    config.resolve.alias['@stream-io/openai-realtime-api'] = false;

    // Tell Rspack that the global scope object for the server bundle is Node's
    // `global`.  This is the server-side counterpart of the client's
    // `globalObject: 'self'` (line 66).  Without this, the CJS2 wrapper that
    // Rspack emits references an undefined global scope, breaking modules that
    // rely on it.
    config.output = {
      ...config.output,
      globalObject: 'global',
    };

    // Inject a polyfill so that bare `global` references inside module code
    // resolve to the real Node.js global object.  Rspack does NOT do this
    // automatically, even with target: 'node', because its default
    // node.global behavior emits a warning stub rather than a true polyfill.
    // This fixes the 39 "Can't resolve 'global'" errors from packages like
    // lodash, bluebird, debug, postcss, tslib, axios, and others.
    config.node = {
      ...config.node,
      global: true,
    };

    // Provide global shims for browser-oriented libraries that expect
    // `window` or `self` to exist.  On the server these are mapped to
    // Node's `global` object so the code doesn't throw ReferenceErrors.
    // We intentionally do NOT polyfill `process` here — the real Node.js
    // process object is already available.
    config.plugins.push(
      new (require('@rspack/core').ProvidePlugin)({
        window: 'global',
        self: 'global'
      })
    );

    // Mark 'ws' as external so rspack doesn't bundle it.
    // Node.js will resolve it at runtime via native require(),
    // preserving the WebSocketServer property on the module export.
    //
    // The pdf-parser workflow (extensions/pdf-parser/lib/PdfTextExtractor.js)
    // needs three heavy/native modules that must not be bundled:
    //   - @napi-rs/canvas: prebuilt N-API (.node) binary; cannot be bundled
    //   - tesseract.js: spawns workers + loads WASM; bundling breaks it
    //   - pdfjs-dist legacy build: large ESM .mjs
    // NOTE: externalizing alone is NOT enough. An rspack external is emitted as a
    // require() that, in the assembled Meteor server bundle, resolves through
    // Meteor's modules-runtime — NOT Node's native loader — and Meteor cannot
    // resolve a .mjs subpath (it threw "Cannot find module
    // 'pdfjs-dist/legacy/build/pdf.mjs'"). PdfTextExtractor.js therefore loads all
    // three with the REAL Node require/import (`__non_webpack_require__` + a
    // webpackIgnore'd dynamic import of a file:// URL), which rspack never sees, so
    // these entries are now just a defensive "never bundle" guard.
    config.externals = [
      'ws',
      'pdfjs-dist/legacy/build/pdf.mjs',
      'tesseract.js',
      '@napi-rs/canvas'
    ];

    // Three dependencies print the same warnings on every server build, and
    // none of them is something this app can act on:
    //   - express looks up a view engine by name at run time (unused here);
    //   - handlebars registers require.extensions hooks when they exist;
    //   - the mongodb driver probes for optional add-ons inside try/catch.
    // Each rule names one file and one message, so any other warning, and any
    // new optional mongodb add-on, still shows.
    config.ignoreWarnings = (config.ignoreWarnings || []).concat([
      { module: /node_modules[\\/]express[\\/]lib[\\/]view\.js$/, message: /Dynamic module path/ },
      { module: /node_modules[\\/]handlebars[\\/]lib[\\/]index\.js$/, message: /require\.extensions is not supported/ },
      {
        module: /node_modules[\\/]mongodb[\\/]lib[\\/]deps\.js$/,
        message: /Can't resolve '(kerberos|@mongodb-js\/zstd|@aws-sdk\/credential-providers|gcp-metadata|snappy|aws4|mongodb-client-encryption)'/
      }
    ]);
  }

  return config;
});
