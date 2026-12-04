---
'@cognitiveproof/softbinding-api-conformance': patch
---

Ship the compiled CLI. 1.1.0 was published without `dist/`, so `npx @cognitiveproof/softbinding-api-conformance` couldn't start. The package now builds itself before it is packed.
