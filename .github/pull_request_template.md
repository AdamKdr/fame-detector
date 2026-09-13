## What changed and why

<!-- One paragraph. If the reviewer has to read the diff to find out why the
     change exists, the description is not doing its job. -->

## Type of change

- [ ] Bug fix
- [ ] New evidence source
- [ ] Scoring or threshold change
- [ ] n8n workflow change
- [ ] Refactor / tooling
- [ ] Documentation

## Risk

<!-- What is the worst thing this could do to a verdict? Scoring changes can
     silently flip famous people to not-famous; call that out explicitly. -->

- [ ] This can change a fame score or a verdict
- [ ] This can change the `/analyze` response shape (update `tests/contract.test.js` in this PR)
- [ ] This adds or changes an environment variable (`.env.example` updated)
- [ ] This touches the n8n workflow (node names are part of the contract)

## How it was verified

- [ ] `npm run verify` passes
- [ ] Added a test that fails without this change
- [ ] Checked a real API response for any newly-mapped field
- [ ] No secrets in the diff

## Notes for the reviewer

<!-- Anything non-obvious: a trade-off you made, a thing you deliberately
     left alone, a follow-up you intend to do. -->
