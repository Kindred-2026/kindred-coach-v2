<!-- Put the Linear issue key (for example KIN-12) in the branch name or the title so Linear links this automatically. -->

## What changed

## How it was checked

- [ ] `pnpm check && pnpm typecheck && pnpm test` pass
- [ ] Any database change is a new migration that still works with the code already live
- [ ] No user-typed text, email addresses or health data added to logs
- [ ] Any new personal data, or new company handling it, is on the privacy page, changes `CONSENT_VERSION`, and is in the export and the deletion
- [ ] Any change to the crisis wording, the crisis patterns or the model instructions adds a test phrase and is flagged for clinical review
