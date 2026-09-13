#!/usr/bin/env node
/**
 * Validates the n8n workflow before it is imported.
 *
 * The workflow JSON is a shipped artefact, not documentation. A malformed
 * file or a connection pointing at a renamed node only surfaces once someone
 * pastes it into the n8n editor - the latest and most annoying possible
 * moment to find out.
 *
 *   npm run check:workflow
 *
 * Exit code 0 = valid, 1 = problems found.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const WORKFLOW_DIR = path.join(__dirname, '..', 'n8n');
const WORKFLOW_PATH = path.join(WORKFLOW_DIR, 'fame-detector.json');

function workflowFiles() {
  return fs
    .readdirSync(WORKFLOW_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => path.join(WORKFLOW_DIR, f));
}

const TRIGGER_TYPE = 'n8n-nodes-base.webhook';
const RESPONSE_TYPE = 'n8n-nodes-base.respondToWebhook';

/**
 * Return a list of human-readable problems. An empty list means the
 * workflow is structurally sound.
 */
function validate(workflow) {
  const problems = [];

  if (!workflow || typeof workflow !== 'object') {
    return ['the workflow file does not contain a JSON object'];
  }

  if (!Array.isArray(workflow.nodes) || workflow.nodes.length === 0) {
    return ['the workflow has no nodes'];
  }

  const nodes = workflow.nodes;
  const names = new Set();

  // --- node integrity ---------------------------------------------------
  for (const node of nodes) {
    if (!node.name) {
      problems.push(`a node has no name: ${JSON.stringify(node).slice(0, 60)}`);
      continue;
    }

    if (names.has(node.name)) {
      problems.push(`duplicate node name "${node.name}"`);
    }
    names.add(node.name);

    if (!node.type) {
      problems.push(`node "${node.name}" has no type`);
    }
  }

  // --- trigger and response ---------------------------------------------
  const triggers = nodes.filter((node) => node.type === TRIGGER_TYPE);
  const responders = nodes.filter((node) => node.type === RESPONSE_TYPE);

  if (triggers.length === 0) {
    problems.push('no webhook trigger node - the workflow can never start');
  } else if (triggers.length > 1) {
    problems.push(
      `${triggers.length} webhook triggers found; expected exactly 1`
    );
  }

  if (responders.length === 0) {
    problems.push(
      'no Respond to Webhook node - callers would hang until timeout'
    );
  }

  // --- connections -------------------------------------------------------
  const connections = workflow.connections || {};

  for (const [source, outputs] of Object.entries(connections)) {
    if (!names.has(source)) {
      problems.push(`connections reference unknown node "${source}"`);
      continue;
    }

    for (const branches of outputs.main || []) {
      for (const link of branches || []) {
        if (!names.has(link.node)) {
          problems.push(`"${source}" connects to unknown node "${link.node}"`);
        }
      }
    }
  }

  // --- reachability ------------------------------------------------------
  // A node that nothing points at silently never runs, which is the sort of
  // thing that survives a code review because the graph looks complete.
  const trigger = triggers[0];
  if (trigger) {
    const reachable = new Set([trigger.name]);
    const queue = [trigger.name];

    while (queue.length > 0) {
      const current = queue.shift();
      const outputs = connections[current]?.main || [];

      for (const branches of outputs) {
        for (const link of branches || []) {
          if (!reachable.has(link.node)) {
            reachable.add(link.node);
            queue.push(link.node);
          }
        }
      }
    }

    for (const name of names) {
      if (!reachable.has(name)) {
        problems.push(
          `node "${name}" is unreachable from the trigger - it will never run`
        );
      }
    }
  }

  // --- every non-terminal node must go somewhere -------------------------
  for (const node of nodes) {
    if (node.type === RESPONSE_TYPE) continue;

    const outputs = connections[node.name]?.main || [];
    const hasTarget = outputs.some((branch) => (branch || []).length > 0);

    if (!hasTarget) {
      problems.push(
        `node "${node.name}" has no outgoing connection - its output is discarded`
      );
    }
  }

  // --- code nodes must at least parse ------------------------------------
  for (const node of nodes) {
    const code = node.parameters?.jsCode;

    if (typeof code !== 'string') continue;

    try {
      // n8n wraps Code node contents in an async function body, so a
      // top-level `return` is valid there even though it is a syntax error
      // in a bare script. Wrap it the same way before parsing.
      new vm.Script(`(async () => {\n${code}\n})`);
    } catch (error) {
      problems.push(
        `node "${node.name}" has invalid JavaScript: ${error.message}`
      );
    }
  }

  return problems;
}

function main() {
  const files = workflowFiles();

  if (files.length === 0) {
    console.error(`  no workflow files found in ${WORKFLOW_DIR}`);
    process.exitCode = 1;
    return;
  }

  let failures = 0;

  for (const file of files) {
    let workflow;

    try {
      workflow = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      console.error(
        `  ${path.basename(file)} is not valid JSON: ${error.message}`
      );
      failures += 1;
      continue;
    }

    const problems = validate(workflow);

    if (problems.length > 0) {
      console.error(
        `\n  ${path.basename(file)} - ${problems.length} problem(s):\n`
      );
      for (const problem of problems) console.error(`  - ${problem}`);
      console.error('');
      failures += 1;
    } else {
      console.log(
        `  ${path.basename(file)} valid (${workflow.nodes.length} nodes, ` +
          `${Object.keys(workflow.connections || {}).length} connected)`
      );
    }
  }

  if (failures > 0) process.exitCode = 1;
}

if (require.main === module) {
  main();
}

module.exports = { validate, WORKFLOW_PATH, WORKFLOW_DIR, workflowFiles };
