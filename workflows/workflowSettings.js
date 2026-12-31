// workflows/workflowSettings.js
//
// The workflow list a build activates, read from the Meteor settings file.
//
//   "private": { "workflows": ["@scope/package", ...] }
//
// Meteor does not hand the --settings file to the build, so the build has to
// find it. In order:
//
//   1. METEOR_SETTINGS_FILE names it. Launch scripts set this. A file named
//      here that is missing or unreadable is a build error.
//   2. Otherwise, the --settings value on the command line of the `meteor`
//      process that started the build, found by looking up the process tree.
//      This is what makes a bare `meteor run --settings X` work. It is best
//      effort: when nothing is found the build goes on without a settings
//      list.
//
// EXTRA_WORKFLOWS still works and is added to whatever the settings list.
//
// Plain CommonJS with no dependencies: rspack.config.js loads it before any
// bundling, and its tests run on a bare checkout
// (tests/unit/workflows/workflowSettings.test.mjs).

const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');

const SETTINGS_FILE_VARIABLE = 'METEOR_SETTINGS_FILE';
const MAX_ANCESTORS = 8;

// Split a command line into arguments, honouring single and double quotes.
function splitCommandLine(commandLine) {
  const args = [];
  let current = '';
  let quote = null;
  let started = false;
  const text = typeof commandLine === 'string' ? commandLine : '';
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) {
        args.push(current);
        current = '';
        started = false;
      }
    } else {
      current += char;
      started = true;
    }
  }
  if (started) {
    args.push(current);
  }
  return args;
}

// The --settings value on one command line, or null. Accepts
// `--settings path`, `--settings=path`, and quoted paths with spaces.
function settingsArgument(commandLine) {
  const args = splitCommandLine(commandLine);
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--settings') {
      const value = args[index + 1];
      return value && value.indexOf('--') !== 0 ? value : null;
    }
    if (arg.indexOf('--settings=') === 0) {
      const value = arg.slice('--settings='.length);
      return value || null;
    }
  }
  return null;
}

// Where the settings file is, and how that was learned.
//   input.env                   the environment (default process.env)
//   input.ancestorCommandLines  command lines of parent processes, nearest
//                               first; pass [] to skip the process lookup
//   input.projectRoot           relative paths resolve against this
// Returns { path, source } with source 'variable' | 'ancestor' | null.
function findSettingsPath(input) {
  const options = input || {};
  const env = options.env || {};
  const projectRoot = options.projectRoot || process.cwd();

  const named = typeof env[SETTINGS_FILE_VARIABLE] === 'string' ? env[SETTINGS_FILE_VARIABLE].trim() : '';
  if (named) {
    return { path: path.resolve(projectRoot, named), source: 'variable' };
  }

  const commandLines = Array.isArray(options.ancestorCommandLines) ? options.ancestorCommandLines : [];
  for (const commandLine of commandLines) {
    // Only a meteor command's --settings counts; other tools use the flag too.
    if (typeof commandLine !== 'string' || !/meteor/i.test(commandLine)) {
      continue;
    }
    const value = settingsArgument(commandLine);
    if (value) {
      return { path: path.resolve(projectRoot, value), source: 'ancestor' };
    }
  }

  return { path: null, source: null };
}

// The workflow names in a parsed settings object.
// Returns { workflows, problems }: problems describes entries that are not
// usable package names. A settings file with no list is not a problem.
function workflowsFromSettings(settings) {
  const result = { workflows: [], problems: [] };
  const list = settings && settings.private ? settings.private.workflows : undefined;
  if (list === undefined || list === null) {
    return result;
  }
  if (!Array.isArray(list)) {
    result.problems.push('private.workflows must be a list of package names');
    return result;
  }
  list.forEach(function(entry, index) {
    const name = typeof entry === 'string' ? entry.trim() : '';
    // A scoped or plain npm package name, nothing else: no paths, no spaces.
    if (!/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(name)) {
      result.problems.push('private.workflows[' + index + '] is not a package name: ' + JSON.stringify(entry));
      return;
    }
    if (!result.workflows.includes(name)) {
      result.workflows.push(name);
    }
  });
  return result;
}

// The names in an EXTRA_WORKFLOWS value.
function workflowsFromVariable(value) {
  if (typeof value !== 'string') {
    return [];
  }
  return value.split(',').map(function(name) { return name.trim(); }).filter(Boolean);
}

// Settings list first, then anything the variable adds, each name once.
function mergeWorkflowLists(settingsList, variableList) {
  const merged = [];
  (settingsList || []).concat(variableList || []).forEach(function(name) {
    if (!merged.includes(name)) {
      merged.push(name);
    }
  });
  return merged;
}

// Read and parse a settings file. Throws with a clear message.
function readSettingsFile(settingsPath) {
  let text;
  try {
    text = fs.readFileSync(settingsPath, 'utf8');
  } catch (error) {
    throw new Error('Could not read the settings file ' + settingsPath + ': ' + error.message);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error('The settings file ' + settingsPath + ' is not valid JSON: ' + error.message);
  }
}

// Command lines of this process's ancestors, nearest first. Never throws:
// a lookup that cannot be done returns what it has, which may be nothing.
function ancestorCommandLines() {
  try {
    return process.platform === 'win32' ? windowsAncestors() : posixAncestors();
  } catch (error) {
    return [];
  }
}

function posixAncestors() {
  const commandLines = [];
  let pid = process.ppid;
  for (let depth = 0; depth < MAX_ANCESTORS && pid && pid > 1; depth++) {
    const output = childProcess.execFileSync('ps', ['-o', 'ppid=,args=', '-p', String(pid)], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000
    }).trim();
    const match = output.match(/^(\d+)\s+([\s\S]*)$/);
    if (!match) {
      break;
    }
    commandLines.push(match[2]);
    pid = Number(match[1]);
  }
  return commandLines;
}

function windowsAncestors() {
  // One PowerShell call walks the whole chain: starting it is slow, so not
  // once per ancestor. Get-CimInstance, because wmic is gone from current
  // Windows.
  const script = [
    '$id = ' + Number(process.ppid),
    'for ($i = 0; $i -lt ' + MAX_ANCESTORS + ' -and $id; $i++) {',
    '  $p = Get-CimInstance Win32_Process -Filter "ProcessId = $id"',
    '  if (-not $p) { break }',
    '  [Console]::Out.WriteLine($p.CommandLine)',
    '  $id = $p.ParentProcessId',
    '}'
  ].join('\n');
  const output = childProcess.execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000, windowsHide: true
  });
  return output.split(/\r?\n/).map(function(line) { return line.trim(); }).filter(Boolean);
}

// Everything the parser needs, in one call.
//   input.env           the environment (default process.env)
//   input.projectRoot   the app directory
//   input.lookup        'auto' looks up the process tree when the variable is
//                       not set; anything else uses the variable only
// Returns { settingsWorkflows, variableWorkflows, workflows, settingsPath, source }.
// Throws when a settings file named by the variable cannot be used, or when
// private.workflows has entries that are not package names.
function resolveWorkflowLists(input) {
  const options = input || {};
  const env = options.env || process.env;
  const projectRoot = options.projectRoot || process.cwd();

  const named = typeof env[SETTINGS_FILE_VARIABLE] === 'string' && env[SETTINGS_FILE_VARIABLE].trim();
  const commandLines = !named && options.lookup === 'auto' ? ancestorCommandLines() : [];
  const found = findSettingsPath({ env: env, ancestorCommandLines: commandLines, projectRoot: projectRoot });

  let settingsWorkflows = [];
  if (found.path) {
    let settings;
    try {
      settings = readSettingsFile(found.path);
    } catch (error) {
      if (found.source === 'variable') {
        throw error;
      }
      // A path guessed from a command line that turns out unreadable: go on
      // without it, and say so.
      console.warn('[WorkflowParser] ' + error.message + ' (found on the meteor command line; continuing without a settings workflow list)');
      settings = null;
      found.path = null;
      found.source = null;
    }
    if (settings) {
      const parsed = workflowsFromSettings(settings);
      if (parsed.problems.length > 0) {
        throw new Error('The workflow list in ' + found.path + ' has problems:\n  ' + parsed.problems.join('\n  '));
      }
      settingsWorkflows = parsed.workflows;
    }
  }

  const variableWorkflows = workflowsFromVariable(env.EXTRA_WORKFLOWS);
  return {
    settingsWorkflows: settingsWorkflows,
    variableWorkflows: variableWorkflows,
    workflows: mergeWorkflowLists(settingsWorkflows, variableWorkflows),
    settingsPath: found.path,
    source: found.source
  };
}

module.exports = {
  SETTINGS_FILE_VARIABLE,
  splitCommandLine,
  settingsArgument,
  findSettingsPath,
  workflowsFromSettings,
  workflowsFromVariable,
  mergeWorkflowLists,
  readSettingsFile,
  ancestorCommandLines,
  resolveWorkflowLists
};
