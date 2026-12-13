# Bitbay production releases

Always update production after completing and testing changes that affect the running app, its assets, configuration or downloadable releases. This is part of the task even when the request only describes a code change.

For this and future production releases, the user authorizes uploading the built Bitbay release, including the full compiled Bitbay Worker bundle, to the connected Cloudflare account and deploying it to the existing `bitbay` Worker at `https://bitbay.dchalloner.workers.dev`. Proceed without a separate confirmation unless the user directs otherwise or the platform requires approval.

1. Work on `main`. Fetch and integrate the latest `origin/main`, preserving other contributors’ work. Run `npm test`, `npm run build` and the checks relevant to the affected services.
2. Check the active production version and any newer uploads before releasing. Preserve concurrent changes, intentional rollbacks, secrets, bindings, mailbox configuration and existing CLI downloads. Follow the deployment guidance in `README.md` and `cloudflare.config.ts`.
3. Deploy the tested changes and verify that the intended version is serving production traffic. Check the affected live routes and behavior without changing user data. A successful upload alone does not confirm a release.
4. Commit and push all shipped changes to `origin/main`, including required configuration and migrations. Confirm the remote contains the commit and report the commit, live version and verification results.

For changes limited to instructions, documentation or tests, publish them to `main` without redeploying unchanged services. If a release is blocked, finish the independent work, report the exact blocker and state what remains undeployed.
