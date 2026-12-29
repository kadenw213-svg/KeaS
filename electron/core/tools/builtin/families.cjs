// The tool families that run in the main process, in the order they are listed. Each file exports
// { owner, records, defaults }: records is a list, or (scope, soFar) => list for ones that depend on who is asking.
// (The families that need the chat or an open tab run in the window: src/core/tools/families.ts. The Kea browser's
// tools and read_site are here, so a run has them with or without the window: logins/browserTools.cjs, siteAccess.cjs.
// YouTube research, on YouTube's API or its pages, is youtube.cjs.
// The same browser tools read and work in the page the person has in front of them: docs/contracts/stage17.md.
// go_to, "take me to …" for the AI, is goto/tool.cjs.)
'use strict';
module.exports = [require('./meta.cjs'), require('./batch.cjs'), require('../../goto/tool.cjs').family, require('./web.cjs'), require('./google.cjs'), require('./sending.cjs'), require('../../logins/siteAccess.cjs').family, require('./youtube.cjs').family, require('../../logins/browserTools.cjs').family, require('../../logins/browserTools.cjs').pagesFamily, require('../../connect/connectAgent.cjs').family];
