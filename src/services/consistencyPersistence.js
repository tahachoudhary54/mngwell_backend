import { ConsistencyIssue } from '../models/ConsistencyIssue.js';
import { buildConsistencyReport } from './consistencyEngine.js';

// Call only with documents whose folders the current request can access.
export async function persistConsistencyReport(userId, documents, resolutions, folders) {
  const report = buildConsistencyReport(documents, resolutions, folders);
  const issues = report.mismatches.map(m => ({
    pairKey: m.pairKey, kind: 'mismatch', documentIds: m.documents.map(d => d.docId),
    fieldKey: m.fieldKey, identityGroupId: m.identityGroupId, severity: m.severity,
    confidence: m.confidence, status: m.reviewStatus, details: m,
  }));
  for (const missing of report.missingFields) {
    for (const fieldKey of missing.fieldKeys || []) {
      issues.push({ pairKey: `${missing.docId}::missing::${fieldKey}`, kind: 'missing_field',
        documentIds: [missing.docId], fieldKey, identityGroupId: missing.identityGroup.id,
        severity: 'low', confidence: null, status: 'pending_review',
        details: { docId: missing.docId, docTitle: missing.docTitle, fieldKey, kind: 'missing_field' },
      });
    }
  }
  const keys = issues.map(i => i.pairKey);
  if (keys.length) {
    await ConsistencyIssue.bulkWrite(issues.map(issue => ({
      updateOne: {
        filter: { userId, pairKey: issue.pairKey },
        update: { $set: { ...issue, active: true } }, upsert: true,
      },
    })));
  }
  const ids = documents.map(d => d._id);
  if (ids.length) {
    await ConsistencyIssue.updateMany({ userId, active: true, pairKey: { $nin: keys },
      documentIds: { $not: { $elemMatch: { $nin: ids } } },
    }, { $set: { active: false } });
  }
  const saved = keys.length ? await ConsistencyIssue.find({ userId, active: true, pairKey: { $in: keys } }).lean() : [];
  const byKey = new Map(saved.map(issue => [issue.pairKey, issue]));
  report.mismatches = report.mismatches.map(m => byKey.get(m.pairKey)).filter(Boolean).map(issue => ({
    ...issue.details, reviewStatus: issue.status,
  }));
  report.missingFields = report.missingFields.map(missing => ({ ...missing,
    fieldKeys: (missing.fieldKeys || []).filter(key => byKey.has(`${missing.docId}::missing::${key}`)),
  }));
  return report;
}
