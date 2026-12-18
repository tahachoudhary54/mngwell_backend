import mongoose from 'mongoose';

export const PERSON_RELATIONS = ['self', 'father', 'mother', 'brother', 'sister', 'other'];
const schema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  relation: { type: String, enum: PERSON_RELATIONS, required: true },
  key: { type: String, required: true },
  label: { type: String, required: true },
}, { timestamps: true });
schema.index({ userId: 1, key: 1 }, { unique: true });
export const PersonIdentity = mongoose.models.PersonIdentity || mongoose.model('PersonIdentity', schema);
