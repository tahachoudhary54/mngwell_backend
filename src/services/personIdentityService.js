import { createHash, randomUUID } from 'node:crypto';
import { PersonIdentity, PERSON_RELATIONS } from '../models/PersonIdentity.js';
import { Document } from '../models/Document.js';
import { ConsistencyResolution } from '../models/ConsistencyResolution.js';

const SINGLE = new Set(['self', 'father', 'mother']);
const LABEL = { self: 'Self', father: 'Father', mother: 'Mother', brother: 'Brother', sister: 'Sister', other: 'Other' };

async function ensurePerson(userId, relation, key) {
  return PersonIdentity.findOneAndUpdate({ userId, key }, {
    $setOnInsert: { userId, key, relation, label: SINGLE.has(relation) ? LABEL[relation] : `${LABEL[relation]} ${key.slice(-6)}` },
  }, { upsert: true, new: true, setDefaultsOnInsert: true }).lean();
}

function groupFor(person) {
  return { personId: person._id, id: String(person._id), relation: person.relation,
    label: person.label, status: 'assigned', updatedAt: new Date() };
}

export async function resolvePersonAssignment(userId, input, existing = null) {
  const relation = input?.relation || 'unknown';
  if (relation === 'unknown') return { personId: null, id: 'unknown', relation: 'unknown', label: 'Unassigned', status: 'unknown' };
  if (!PERSON_RELATIONS.includes(relation)) throw Object.assign(new Error('Confirm the family relationship first.'), { status: 400 });
  if (input.personId) {
    if (!/^[a-f\d]{24}$/i.test(String(input.personId))) throw Object.assign(new Error('Invalid person identity.'), { status: 400 });
    const person = await PersonIdentity.findOne({ _id: input.personId, userId, relation }).lean();
    if (!person) throw Object.assign(new Error('Person identity not found.'), { status: 404 });
    return groupFor(person);
  }
  if (existing?.personId && existing.relation === relation && !input.createPerson) return existing;
  if (SINGLE.has(relation)) return groupFor(await ensurePerson(userId, relation, `relation:${relation}`));
  if (!input.createPerson) throw Object.assign(new Error('Choose an existing person or add another person.'), { status: 409 });
  return groupFor(await ensurePerson(userId, relation, `person:${randomUUID()}`));
}

// Preserve explicit legacy assignments. A generic sibling or unnamed group needs confirmation.
export async function migratePersonAssignments(userId, docs) {
  const migrated = [];
  for (const doc of docs) {
    const old = doc.identityGroup;
    if (!old || old.personId || old.status !== 'assigned' || !PERSON_RELATIONS.includes(old.relation)) continue;
    // Custom legacy parent groups may represent different people. Keep them
    // intact until the user confirms the relationship in the new system.
    if (['father', 'mother'].includes(old.relation) && old.id !== old.relation) continue;
    if (!SINGLE.has(old.relation) && (!old.id || old.id === old.relation)) continue;
    const key = SINGLE.has(old.relation) ? `relation:${old.relation}` :
      `legacy:${createHash('sha256').update(`${old.relation}:${old.id}`).digest('hex')}`;
    const person = await ensurePerson(userId, old.relation, key);
    const group = groupFor(person);
    const result = await Document.updateOne({ _id: doc._id, userId, 'identityGroup.id': old.id,
      'identityGroup.personId': null }, { $set: { identityGroup: group } });
    if (result.modifiedCount) {
      doc.identityGroup = group;
      migrated.push({ docId: doc._id, oldId: old.id, personId: String(person._id) });
    } else {
      const current = await Document.findOne({ _id: doc._id, userId });
      if (current) doc.identityGroup = current.identityGroup;
    }
  }
  // Keep prior decisions attached when both documents migrate to the same person.
  for (const personId of new Set(migrated.map(m => m.personId))) {
    const changed = migrated.filter(m => m.personId === personId);
    const same = docs.filter(d => String(d.identityGroup?.personId || '') === personId);
    if (same.length < 2) continue;
    await ConsistencyResolution.updateMany({ userId, identityGroupId: { $in: changed.map(m => m.oldId) },
      documentIds: { $not: { $elemMatch: { $nin: same.map(d => d._id) } } },
    }, { $set: { identityGroupId: personId, identityGroupLabel: same[0].identityGroup.label } });
  }
  return docs;
}

export async function listPersonIdentities(userId) {
  return PersonIdentity.find({ userId }).select('relation label').sort({ createdAt: 1 }).lean();
}
