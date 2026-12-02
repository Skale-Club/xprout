# Content reports in the Play experience

Guests can report a menu, a restaurant, or a completed assistant answer within the app. A report uses a fixed reason and the existing content reference. The report record does not copy the guest's name, contact details or full chat transcript. Assistant reports require the browser's verified phone to own the cited answer. Menu and restaurant reports are rate-limited and do not require the guest to register.

Guests can also hide a restaurant in the current browser. This is a local preference and can be undone. It does not change the restaurant's published availability, other users' menus, or existing orders.

Platform staff review the bounded queue at /admin/content-reports. Inspect the cited material, use the existing restaurant controls to limit or remove content when appropriate, and record the decision after taking action. A restaurant user has no access to the global queue. No report automatically deactivates a restaurant or alters sales.

Google Play's generative AI guidance singles out conversational experiences in which generation is central, and excludes limited AI that improves an existing productivity feature. The Xprout assistant is optional and conversational, so its answers have an in-app report action. Tenant-published menus and media warrant independent moderation under the UGC policy. See [AI scope](https://support.google.com/googleplay/android-developer/answer/14094294?hl=en), [AI reporting](https://support.google.com/googleplay/android-developer/answer/13985936?hl=en) and [UGC](https://support.google.com/googleplay/android-developer/answer/9876937?hl=en).

Reports contain outcome and references without reporter IDs or contact details. If a reported chat answer is deleted through account erasure, its report row is also deleted. The moderation decision audit may retain the date, report ID and resolution for abuse prevention and accountability. It does not retain the message or the reporter's identity.

The existing terms prohibit harmful and misleading uploads. The regular and embedded publisher sign-in screens explain acceptance and link to the current terms before users enter the dashboard. Existing publication spans live product updates, the staging publish action, tenant website and blog paths and authorized MCP writers. The reporting feature does not create or backdate a consent record.
