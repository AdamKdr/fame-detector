/**
 * Tests for scripts/validate-workflow.js.
 *
 * The interesting cases are the synthetic broken workflows: each one is a
 * mistake that is easy to make while editing the n8n graph in the browser
 * and impossible to notice until the import fails (or silently does nothing).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const { validate, workflowFiles } = require('../scripts/validate-workflow');

/** The smallest workflow that should pass. */
function makeWorkflow(overrides = {}) {
  return {
    nodes: [
      { name: 'Webhook', type: 'n8n-nodes-base.webhook', parameters: {} },
      {
        name: 'Respond',
        type: 'n8n-nodes-base.respondToWebhook',
        parameters: {}
      }
    ],
    connections: {
      Webhook: { main: [[{ node: 'Respond', type: 'main', index: 0 }]] }
    },
    ...overrides
  };
}

test('every shipped workflow is valid', () => {
  const files = workflowFiles();

  assert.ok(
    files.length >= 2,
    `expected at least the fame-detector and traveler workflows, found ${files.length}`
  );

  for (const file of files) {
    const workflow = JSON.parse(fs.readFileSync(file, 'utf8'));

    assert.deepEqual(validate(workflow), [], `${file} has structural problems`);

    // import:workflow fails without it (NOT NULL constraint on
    // workflow_entity.id) - catch that before it reaches n8n.
    assert.ok(
      typeof workflow.id === 'string' && workflow.id.length > 10,
      `${file} is missing a top-level id`
    );
  }
});

test('a minimal correct workflow passes', () => {
  assert.deepEqual(validate(makeWorkflow()), []);
});

test('a connection to a renamed node is caught', () => {
  const workflow = makeWorkflow();
  workflow.connections.Webhook.main[0][0].node = 'Responds';

  const problems = validate(workflow);

  assert.ok(
    problems.some((problem) => problem.includes('Responds')),
    `expected an unknown-node problem, got ${JSON.stringify(problems)}`
  );
});

test('a missing webhook trigger is caught', () => {
  const workflow = makeWorkflow();
  workflow.nodes = workflow.nodes.filter(
    (node) => node.type !== 'n8n-nodes-base.webhook'
  );

  const problems = validate(workflow);

  assert.ok(problems.some((problem) => problem.includes('no webhook trigger')));
});

test('a missing Respond node is caught', () => {
  const workflow = makeWorkflow();
  workflow.nodes = workflow.nodes.filter(
    (node) => node.type !== 'n8n-nodes-base.respondToWebhook'
  );

  const problems = validate(workflow);

  assert.ok(
    problems.some((problem) => problem.includes('Respond to Webhook')),
    'without a response node the caller blocks until it times out'
  );
});

test('a node that nothing points at is caught', () => {
  // The classic edit-in-the-browser accident: you add a node, forget to
  // reconnect, and it just sits there doing nothing forever.
  const workflow = makeWorkflow({
    nodes: [
      ...makeWorkflow().nodes,
      { name: 'Orphan', type: 'n8n-nodes-base.set', parameters: {} }
    ]
  });

  const problems = validate(workflow);

  assert.ok(
    problems.some((problem) => problem.includes('unreachable')),
    `expected an unreachable problem, got ${JSON.stringify(problems)}`
  );
});

test('a dead-end node with no outgoing connection is caught', () => {
  const workflow = makeWorkflow({
    nodes: [
      ...makeWorkflow().nodes,
      { name: 'Dead End', type: 'n8n-nodes-base.set', parameters: {} }
    ],
    connections: {
      Webhook: { main: [[{ node: 'Respond', type: 'main', index: 0 }]] },
      DeadEnd: { main: [[]] }
    }
  });

  const problems = validate(workflow);

  assert.ok(
    problems.some((problem) => problem.includes('no outgoing connection')),
    `expected a dead-end problem, got ${JSON.stringify(problems)}`
  );
});

test('invalid JavaScript in a Code node is caught', () => {
  const workflow = makeWorkflow({
    nodes: [
      ...makeWorkflow().nodes,
      {
        name: 'Broken Code',
        type: 'n8n-nodes-base.code',
        parameters: { jsCode: 'const x = ;' }
      }
    ],
    connections: {
      Webhook: {
        main: [[{ node: 'Broken Code', type: 'main', index: 0 }]]
      },
      'Broken Code': {
        main: [[{ node: 'Respond', type: 'main', index: 0 }]]
      }
    }
  });

  const problems = validate(workflow);

  assert.ok(problems.some((problem) => problem.includes('invalid JavaScript')));
});

test('a top-level return in a Code node is accepted', () => {
  // n8n wraps code node contents in an async function, so `return` at the
  // top level is correct there. A naive validator rejects it.
  const workflow = makeWorkflow({
    nodes: [
      ...makeWorkflow().nodes,
      {
        name: 'Code',
        type: 'n8n-nodes-base.code',
        parameters: { jsCode: 'return [{ json: { ok: true } }];' }
      }
    ],
    connections: {
      Webhook: { main: [[{ node: 'Code', type: 'main', index: 0 }]] },
      Code: { main: [[{ node: 'Respond', type: 'main', index: 0 }]] }
    }
  });

  assert.deepEqual(validate(workflow), []);
});

test('duplicate node names are caught', () => {
  const workflow = makeWorkflow();
  workflow.nodes.push({
    name: 'Webhook',
    type: 'n8n-nodes-base.webhook',
    parameters: {}
  });

  const problems = validate(workflow);

  assert.ok(problems.some((problem) => problem.includes('duplicate')));
});

test('a non-object workflow is reported rather than throwing', () => {
  assert.ok(validate(null).length > 0);
  assert.ok(validate({}).length > 0);
  assert.ok(validate({ nodes: [] }).length > 0);
});
