// Recognize only a guarded Properties loader and a closed family of Gradle
// property accessors. Leave all other reads visible to the ordinary scanner.
export function bindKotlinPropertyInputs(source: string, bindFile: (path: string) => void,
  bindEnvironment: (key: string) => void): string {
  const loader = /\bval\s+(\w+)\s*=\s*Properties\(\)\.apply\s*\{\s*val\s+(\w+)\s*=\s*rootProject\.file\("([\w.-]+)"\)\s*if\s*\(\2\.exists\(\)\)\s*\{\s*\2\.inputStream\(\)\.use\(::load\)\s*\}\s*\}/g;
  const properties = new Set<string>();
  const script = source.replace(loader, (expression: string, variable: string, _local: string, path: string) => {
    // local.properties is already an optional private input in every build root.
    if (path !== "local.properties") return expression;
    bindFile(path);
    properties.add(variable);
    return "";
  });
  const getter = /\bfun\s+(\w+)\(\s*(\w+):\s*String,\s*(\w+):\s*String,\s*(\w+):\s*String\s*=\s*""\s*\):\s*String\s*\{\s*return\s+project\.providers\.gradleProperty\(\2\)\.orNull\s*\?:\s*(\w+)\.getProperty\(\2\)\s*\?:\s*System\.getenv\(\3\)\s*\?:\s*\4\s*\}/g;
  const matches = [...script.matchAll(getter)];
  if (matches.length !== 1 || !properties.has(matches[0]![5]!)) return script;
  const [, name, propertyKey, envKey, fallback] = matches[0]!;
  const names = new Set([name!]);
  let remaining = script.replace(getter, "");
  const wrapper = /\bfun\s+(\w+)\(\s*(\w+):\s*String,\s*(\w+):\s*String,\s*(\w+):\s*(Boolean|Int|Long|Float)\s*\):\s*\5\s*\{\s*return\s+(\w+)\(\2,\s*\3,\s*\4\.toString\(\)\)\s*\.to(BooleanStrict|Int|Long|Float)OrNull\(\)\s*\?:\s*\4\s*\}/g;
  remaining = remaining.replace(wrapper, (expression: string, caller: string, p: string, e: string,
    d: string, type: string, callee: string, conversion: string) => {
    if (callee !== name || p !== propertyKey || e !== envKey || d !== fallback ||
        conversion.replace("Strict", "") !== type) return expression;
    names.add(caller);
    return "";
  });
  // Each reference must be an invocation with literal property and environment
  // names. Reject method references, positional/dynamic keys and other callers.
  const references = new RegExp(`\\b(?:${[...names].join("|")})\\b`, "g");
  const args = new RegExp(`^\\s*\\(\\s*${propertyKey}\\s*=\\s*"[A-Za-z0-9_.-]+"\\s*,\\s*${envKey}\\s*=\\s*"([A-Z_][A-Z0-9_]*)"\\s*(?=[,)])`);
  const keys = new Set<string>();
  for (const reference of remaining.matchAll(references)) {
    const match = args.exec(remaining.slice(reference.index! + reference[0].length));
    if (!match) return script;
    keys.add(match[1]!);
  }
  if (!keys.size) return script;
  for (const key of keys) bindEnvironment(key);
  // Keep the rest of the original text available for independent read checks.
  return script.replace(getter, "");
}
