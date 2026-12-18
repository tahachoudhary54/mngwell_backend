// Expected extracted fields are review targets, not legal document requirements.
const PROFILES = [
  [/electricity|electric\s*bill|utility\s*bill|water\s*bill|gas\s*bill/i, ['fullName', 'address', 'documentNumber']],
  [/aadhaar|aadhar/i, ['fullName', 'dateOfBirth', 'address', 'documentNumber']],
  [/\bpan\b/i, ['fullName', 'dateOfBirth', 'fatherName', 'documentNumber']],
  [/passport|driving licen[cs]e/i, ['fullName', 'dateOfBirth', 'address', 'documentNumber', 'expiryDate']],
  [/voter/i, ['fullName', 'address', 'documentNumber']],
  [/insurance|warranty/i, ['fullName', 'documentNumber', 'expiryDate']],
  [/vehicle/i, ['fullName', 'vehicleNumber', 'expiryDate']],
];

const LABELS = {
  fullName: 'Name', dateOfBirth: 'Date of birth', address: 'Address',
  documentNumber: 'Document number', vehicleNumber: 'Vehicle number',
  expiryDate: 'Expiry date', fatherName: "Father’s name", motherName: "Mother’s name",
  mobileNumber: 'Mobile number', email: 'Email', gender: 'Gender', careOf: 'Care Of',
};

const ALIASES = {
  fullName: /\b(?:full\s*name|holder\s*name|consumer\s*name|name)\s*[:\-]/i,
  dateOfBirth: /\b(?:date\s*of\s*birth|dob)\s*[:\-]/i,
  mobileNumber: /\b(?:mobile|phone|contact)\s*(?:number|no\.?)?\s*[:\-]/i,
  address: /\b(?:address|addr)\s*[:\-]/i,
  documentNumber: /\b(?:document|account|consumer|bill|policy|passport|card)\s*(?:number|no\.?)\s*[:\-]/i,
  expiryDate: /\b(?:expiry|expires|valid\s*(?:until|till|to))\s*(?:date)?\s*[:\-]/i,
};

export function analyseDocumentCompleteness(doc, requestedField = null) {
  const category = `${doc.docType || ''} ${doc.title || ''}`;
  const profile = PROFILES.find(([pattern]) => pattern.test(category));
  const expected = profile ? profile[1] : ['fullName'];
  const fields = doc.extractedFields || {};
  const text = [doc.ocrText, ...(doc.pages || []).map(p => p.text)].filter(Boolean).join('\n');
  const analysed = Boolean(text.trim() || doc.originalOcrFields || Object.values(fields).some(v => v != null && String(v).trim()));
  const keys = requestedField && LABELS[requestedField] ? [requestedField] : expected;
  const results = keys.map(key => {
    const value = key === 'expiryDate' ? doc.expiryDate : fields[key];
    let status;
    if (value != null && String(value).trim() !== '') status = 'present';
    else if (!expected.includes(key) && !['mobileNumber', 'email'].includes(key)) status = 'not_applicable';
    else if (!analysed) status = 'not_analysed';
    else if (ALIASES[key]?.test(text)) status = 'possibly_not_extracted';
    else status = expected.includes(key) ? 'unavailable' : 'optional_unavailable';
    return { key, label: LABELS[key] || key, status };
  });
  return { title: doc.title || 'Document', fields: results };
}

export function renderDocumentCompleteness(documents, requestedField = null) {
  const results = documents.filter(d => d.status === 'active').map(d => analyseDocumentCompleteness(d, requestedField));
  const issues = results.filter(r => r.fields.some(f => !['present', 'not_applicable'].includes(f.status)));
  const labels = { unavailable: 'not available in extracted data; check the original', optional_unavailable: 'not recorded (may be optional)', possibly_not_extracted: 'label found in OCR text but value not extracted', not_analysed: 'not yet analysed' };
  if (!issues.length) return 'No missing applicable fields were found in your active, accessible documents.';
  return '**Document completeness**\n\n' + issues.map(r => `- **${r.title}**: ${r.fields.filter(f => labels[f.status]).map(f => `${f.label} — ${labels[f.status]}`).join('; ')}`).join('\n') + '\n\nReview the original document before correcting extracted details. An empty extraction does not prove the field is absent from the original.';
}
