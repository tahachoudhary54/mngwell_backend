import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  pairKey: { type: String, required: true },
  documentIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Document' }],
  fieldKey: { type: String, required: true },
  kind: { type: String, enum: ['mismatch', 'missing_field'], default: 'mismatch' },
  identityGroupId: String,
  severity: String,
  confidence: Number,
  status: { type: String, enum: ['pending_review', 'resolved', 'ignored', 'reopened'], default: 'pending_review' },
  active: { type: Boolean, default: true },
  details: { type: mongoose.Schema.Types.Mixed, required: true },
}, { timestamps: true });
schema.index({ userId: 1, pairKey: 1 }, { unique: true });
export const ConsistencyIssue = mongoose.models.ConsistencyIssue || mongoose.model('ConsistencyIssue', schema);
