# Failed imported member in SWC's React Native Web fixtures

On SWC `52efb5cb2c50c8348a7dc54ed42aeb35c675009a`, the TypeScript analyzer
dropped the entire `createElement/index.js` fixture. Its imported
`AccessibilityUtil` object re-exports an alias for a member from a file the
compiler rejects. The call to that member carried the `invalid-code`
reason without a cause, and the link validator rejected it.

A read-only replay of the 268 tracked package files on Node 24.21.0
reproduced the defect. The candidate reduces the number of failed files
from 193 to 192, produces 14 links in the recovered file and keeps the
affected call unresolved. Its cause is
`src/modules/AccessibilityUtil/propsToAccessibilityComponent.js`.
The compiler's validation rules and the other failed files are unchanged.

A three-file test reproduces the missing cause on the baseline. It imports
a failed JavaScript file into an exported object, then calls the object's
member through an alias. The candidate records the precise failed file.

This experiment measures a package subset. The full SWC replay and corpus
score are separate.

On `d39b15e4`, all 193 TypeScript resolution and taint-retry tests passed.
Changed-file formatting passed. The five unbound-method ESLint findings
also occur on the parent at the same unchanged statements.
