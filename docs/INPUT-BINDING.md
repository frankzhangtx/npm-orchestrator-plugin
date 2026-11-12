# Build input binding

The current input model binds a finite set of observed build files, runtime
metadata, plugin artifacts, literal file references and environment keys. An
input binding with `complete: true` means this model found no unresolved input;
it is not proof that arbitrary Gradle code has no other file, network, process
or plugin-internal dependencies. New input forms need an adapter and regression
evidence before they can join the supported model.

## Supported forms and remediation

| Input | Binding | When unavailable |
| --- | --- | --- |
| Build scripts, wrapper, version catalogs, declared build logic and policy | File content and mode in the selected build inventory | Restore the required ordinary files and refresh |
| Literal `file(...)` / `files(...)` references | Ordinary file content; external files receive opaque labels | Dynamic collections, unsafe paths and oversized inputs stay blocked |
| Literal dependency `fileTree(...)` and `flatDir` directories | Bounded directory inventory, including new files | Dynamic directories, links and traversal limits stay blocked |
| `System.getenv('KEY')` / `providers.environmentVariable('KEY')` | Literal key and actual value are bound with HMAC | Dynamic key expressions are unsupported; a key declaration does not resolve them |
| Direct `file('path').readText()` / `file('path').readBytes()` | Exact declared repository-relative ordinary file, plus script bytes | Add that file to `automation/project-inputs.json`; missing files and links remain blocked |
| Explicitly declared environment keys | Key must exist; value enters HMAC only | Supply the missing value in the execution environment and refresh |
| Observed plugin JARs, JVM/SDK metadata | Artifact bytes or selected metadata are reread | Refresh after restoring/replacing the relevant artifact or environment |
| Gradle user init scripts | Script names and bytes are bound | Direct or indirect reads recognized in these scripts remain unsupported until an adapter binds their inputs |

The direct file-read form above is deliberately limited: an unqualified Gradle
`file` call, an uninterpolated literal path, and a parameter-free `readText` or
`readBytes` call on that result. Aliases, computed paths, arbitrary readers,
`System.getProperty`, `mavenLocal()` and dynamic applied scripts remain outside
this model. An unsupported input is not fixed by repeatedly refreshing or by
declaring unrelated files or environment keys. Use a capability adapter that
binds that read, or explicitly revise the build to a supported form.

## Exact private input declarations

For a root build script containing:

```groovy
def privateToken = file('private/token.txt').readText()
def repositoryToken = System.getenv('ORCHESTRATOR_PRIVATE_TOKEN')
```

the declaration is:

```json
{
  "version": 1,
  "files": ["private/token.txt"],
  "environmentKeys": ["ORCHESTRATOR_PRIVATE_TOKEN"]
}
```

Paths in the declaration are relative to the Git root. A direct file call in a
module build script resolves relative to that script's module directory, so
declare the resulting repository-relative path. Declarations contain names,
never secret values. They must use the exact schema, contain at most 64 files
and 64 environment keys, and cannot traverse outside the repository or approve
symbolic links. The declaration itself and each bound file are fingerprinted.

A declaration discharges only the exact supported direct read. For example,
adding `ORCHESTRATOR_PRIVATE_TOKEN` does not authorize `System.getenv(keyFromPlugin)`,
and declaring one literal file does not authorize a second computed file read.

## Diagnostic outcomes and execution

- `INPUT_DECLARATION_REQUIRED`: a supported direct literal read needs its exact
  file declaration. Each unresolved read identifies its repository-relative
  source script, that script's SHA-256, and the exact repository-relative file
  required by the declaration. Two reads in one script remain separate until
  each file is declared. The diagnostic does not include file contents or
  environment values. Add the matching declarations and refresh; restore
  missing files first.
- `INPUT_MODEL_UNSUPPORTED`: the read is outside the finite adapter model.
  Keep automatic verification blocked until that read has supported binding.
- `INPUT_BINDING_INCOMPLETE`: declared files/environment or required probe
  evidence are missing, invalid or unsafe. Correct the reported cause and refresh.

These outcomes never grant execution authority. Approval and worker boundaries
continue to recompute the binding. Changed declared bytes, changed environment
values, an invalid declaration or any unresolved input reject the approved
profile. Updating declarations requires a fresh profile/proposal; it cannot
silently change an existing contract. Diagnostic caches never replace task
execution evidence.
