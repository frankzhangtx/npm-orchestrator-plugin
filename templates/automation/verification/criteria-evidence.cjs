"use strict";

const fs = require("node:fs");

function acceptanceEvidence(contract, green, review) {
  if (contract.schemaVersion !== 10) return null;
  if (green?.valid !== true || review?.state !== "PASSED")
    throw new Error("V10 acceptance requires valid GREEN inventory and independent Review verification");
  const cases = new Map((green.cases ?? []).filter(item => item.classification === "behavior")
    .map(item => [item.id, item]));
  const mappings = contract.verification.criteriaEvidence ?? [];
  return contract.acceptanceCriteria.map((criterion, index) => {
    const number = index + 1;
    const declared = contract.verification.cases.filter(item => item.criterion === number);
    const explicit = mappings.find(item => item.criterion === number);
    const behavior = explicit?.kind === "behavior"
      ? explicit.references : declared.map(item => item.id);
    for (const id of behavior) {
      const actual = cases.get(id);
      if (!actual?.valid || actual.actual?.result !== "SUCCESS")
        throw new Error(`Acceptance criterion ${number} lacks a passing GREEN behavior case: ${id}`);
    }
    const compile = explicit?.kind === "build" ? explicit.references : [];
    for (const task of compile) {
      const checkpoint = review.checkpoints?.assemble;
      const attempt = Number.isInteger(checkpoint?.attempt) ? review.attempts?.[checkpoint.attempt] : null;
      if (!attempt || attempt.part !== "assemble" || attempt.state !== "PASSED" || attempt.exitCode !== 0 ||
          !review.plan?.tasks?.assembleTasks?.includes(task))
        throw new Error(`Acceptance criterion ${number} lacks executed Review compile evidence: ${task}`);
    }
    if (!behavior.length && !compile.length)
      throw new Error(`Acceptance criterion ${number} has no applicable execution evidence`);
    return {criterion: number, requirement: criterion,
      obligations: [...(behavior.length ? [{kind:"behavior",references:behavior,phase:"GREEN"}] : []),
        ...(compile.length ? [{kind:"compile",references:compile,phase:"REVIEW"}] : [])]};
  });
}

module.exports = {acceptanceEvidence};
if (require.main === module) {
  try {
    const [contract, green, review] = process.argv.slice(2).map(file => JSON.parse(fs.readFileSync(file, "utf8")));
    process.stdout.write(JSON.stringify(acceptanceEvidence(contract, green, review)) + "\n");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
