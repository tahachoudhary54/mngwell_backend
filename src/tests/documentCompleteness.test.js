import test from 'node:test';
import assert from 'node:assert/strict';
import { analyseDocumentCompleteness } from '../services/documentCompleteness.js';
import { classifyIntentSemantically, generateDocumentIntelligenceResponse } from '../services/documentIntelligence.js';

test('completeness distinguishes OCR evidence, unknown and inapplicable fields', () => {
  const bill = { title: 'Electricity Bill', docType: 'Other', status: 'active', extractedFields: { address: 'Test address' }, ocrText: 'Name: Test Person' };
  assert.equal(analyseDocumentCompleteness(bill).fields.find(f => f.key === 'fullName').status, 'possibly_not_extracted');
  assert.equal(analyseDocumentCompleteness(bill).fields.find(f => f.key === 'documentNumber').status, 'unavailable');
  assert.equal(analyseDocumentCompleteness({ title: 'Electricity Bill' }).fields[0].status, 'not_analysed');
  assert.equal(analyseDocumentCompleteness(bill, 'dateOfBirth').fields[0].status, 'not_applicable');
});

test('personal completeness questions use stored records including Other bills', async () => {
  const documents = [
    { _id: 'a', title: 'Electricity Bill', docType: 'Other', status: 'active', extractedFields: { fullName: null }, ocrText: 'Bill reference: test' },
    { _id: 'b', title: 'Passport', docType: 'Passport', status: 'active', extractedFields: { fullName: 'Test Person', dateOfBirth: '2000-01-01', address: 'Test address', documentNumber: 'TEST', }, expiryDate: '2030-01-01' },
  ];
  for (const question of ['Which document has missing information?', 'Is my electricity bill complete?', "Which documents don't have a name?", 'Show documents with missing mobile numbers.', 'Mere kis document mein information missing hai?']) {
    const intentResolution = await classifyIntentSemantically(question);
    assert.equal(intentResolution.requiresDocumentAccess, true, question);
    assert.equal(intentResolution.subIntent, 'missing_info', question);
    const answer = await generateDocumentIntelligenceResponse({ question, documents, intentResolution });
    assert.match(answer.answer, /Electricity Bill/, question);
    assert.match(answer.answer, /Name|Mobile number/, question);
  }
});

test('completeness follow-ups retain personal scope', async () => {
  const history = [{ role: 'user', content: 'Is my electricity bill complete?' }, { role: 'assistant', content: 'Please verify your security password.' }];
  const intent = await classifyIntentSemantically('And what about the mobile number?', history);
  assert.equal(intent.subIntent, 'missing_info');
  assert.equal(intent.requiresDocumentAccess, true);
  assert.equal(intent.documentCategory, 'utility');
});
