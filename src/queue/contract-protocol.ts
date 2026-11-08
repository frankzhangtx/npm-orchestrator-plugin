import {createRequire} from 'node:module';
// Queue, delegation and model execution share the installed validator's version table.
const protocol=createRequire(import.meta.url)('../../templates/automation/verification/contract-protocol.cjs') as {
  inventoryVersion(version:unknown): boolean;
  continuityVersion(version:unknown): boolean;
  buildPolicyVersion(version:unknown): boolean;
  adaptationVersion(version:unknown): boolean;
};
export const {inventoryVersion,continuityVersion,buildPolicyVersion,adaptationVersion}=protocol;
