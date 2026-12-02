# Google Play reviewer access

The Google Play reviewer enters through **Google Play reviewer sign-in** on the Xprout sign-in screen, or opens `/auth/play-review` on the canonical identity origin. The credentials open a sample restaurant with the ordinary merchant dashboard, menu editor, table management, waiter ordering, kitchen display, and order history. The sample restaurant has a complimentary active Menu + Payments entitlement and accepts sample cash orders.

The reviewer Firebase credential differs from the mailbox password. Store the application password in the release credential vault and share it only through Play Console. The app receives a signed Firebase ID token. The server verifies the isolated project, exact provider UID and verified email, then checks the same user with Firebase's account lookup before issuing and reading the native session.

## Runtime configuration

Keep these values in the application runtime environment. Item values should come from the reviewed Firebase and provisioning receipts.

| Name | Purpose |
| --- | --- |
| `PLAY_REVIEW_AUTH_ENABLED` | Set to `true` when the schema, identity, tenant and provider safeguards are ready |
| `PLAY_REVIEW_AUTH_PROJECT_ID` | Dedicated Xprout reviewer Firebase project |
| `PLAY_REVIEW_FIREBASE_PROJECT_NUMBER` | Number of that Firebase project |
| `PLAY_REVIEW_FIREBASE_API_KEY` | Public web API key for that project |
| `PLAY_REVIEW_AUTH_SUBJECT` | Exact Firebase reviewer UID |
| `PLAY_REVIEW_AUTH_EMAIL` | Exact verified reviewer email |
| `PLAY_REVIEW_AUTH_USER_ID` | Exact provisioned native app user UUID |
| `PLAY_REVIEW_TENANT_ID` | Exact sample tenant UUID, kept configured even with review sign-in disabled |
| `PLAY_REVIEW_GUEST_AUTH_USER_ID` | Optional separate native customer UUID for guest review |
| `PLAY_REVIEW_GUEST_AUTH_SUBJECT` | Exact Firebase UID for that customer |
| `PLAY_REVIEW_GUEST_AUTH_PHONE` | Exact Firebase fictional test number in E.164 format |

The isolated Firebase project needs the canonical identity hostname in its approved domains. Grant the existing Xprout X.509 workload principal only `firebaseauth.users.get` in the reviewer project, using the custom review lookup role. Keep ordinary Firebase authentication enabled in native mode. The primary project's Google and phone sign-ins continue through their existing provider paths.

## Provisioning

1. Verify the reviewer Firebase project, UID and verified address against the owned mailbox record. Generate distinct local user and tenant UUIDs and retain them for both the runtime configuration and operator receipt.
2. Apply the provider constraint through the owned schema workflow. See [Owned database schema changes](owned-schema/README.md).
3. From the approved operator environment, set `PLAY_REVIEW_DATABASE_URL` securely for the owned `xmartmenu` database using the `xmartmenu_owner` role. Use the same arguments throughout.

   ```text
   node scripts/ops/provision-play-reviewer.mjs --tenant-id <tenant-uuid> --user-id <user-uuid> --project <isolated-project-id> --subject <firebase-uid>
   node scripts/ops/provision-play-reviewer.mjs --inspect --tenant-id <tenant-uuid> --user-id <user-uuid> --project <isolated-project-id> --subject <firebase-uid>
   node scripts/ops/provision-play-reviewer.mjs --apply --tenant-id <tenant-uuid> --user-id <user-uuid> --project <isolated-project-id> --subject <firebase-uid>
   ```

   The first command is offline. Inspect returns schema readiness and the fixture state without changes. Apply creates the sample rows in one transaction and verifies them before commit. Keep the setup receipt. A repeated apply checks the existing fixture, and a collision or changed isolation condition stops the operation. Add `--guest-user-id <customer-uuid> --guest-subject <guest-firebase-uid> --enable-chat` to all three commands for live guest review. The chat option enables text and voice with a limit of 20 user messages per phone per day and uses the platform model settings.
4. Configure the pinned tenant safeguards and verify both mobile browser and Android Play-installed sign-in. Check menu, waiter order, KDS, order transitions and sign-out. Check that the blocked staff credential mutations and billing actions leave no external effects. Disable the sign-in flag to revoke access while preserving tenant restrictions.

The public sample menu is available at `/xprout-play-review`. For signed-in guest coverage, open `/auth/play-review/guest`, enter the fictional number provided in Play Console, and complete Firebase's normal verification using the reusable code provided there. Firebase sends no SMS for the configured number. A successful sign-in opens the sample menu. Open the chat widget to try a text message or voice note, then reopen the widget to check history. The guest account also works for sample cash orders, order history, loyalty when enabled, and private sample menus.

The guest login replaces the current native session. To return to merchant review, reopen `/auth/play-review` and use the merchant credentials. Store the phone code outside Git in the release credential vault and share it only through the private Play Console review instructions. Keep the synthetic Firebase phone configuration isolated from the primary project.

Seeded staff profiles display the team interface. Staff invite, recovery links, and contact email delivery are unavailable in the sample restaurant.
