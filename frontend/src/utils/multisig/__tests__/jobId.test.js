import { Keypair } from '@stellar/stellar-sdk';
import { parseJobId, readCreatedJobId } from '../jobId.js';
import { readMenuStateFromUrl } from '../../mainMenuRoutes.js';

// Review SGF-11: gemeinsame Regel fuer Job-IDs (Anlage, Navigation, Pfad, Vermerk).
describe('parseJobId (SGF-11)', () => {
  it.each([
    ['Node UUID', '3f2b8c1e-9d4a-4b7e-8c21-5a6f0e9d1b37'],
    ['Node Rueckfall', 'lq8x2k-9f3a1b2c'],
    ['PHP 24 Hex', '0123456789abcdef01234567'],
    ['64 Zeichen', 'a'.repeat(64)],
    ['Unterstrich', 'job_1'],
  ])('gilt: %s', (_n, id) => {
    expect(parseJobId(id)).toBe(id);
  });
  it.each([
    ['leer', ''],
    ['Leerzeichen am Rand', ' job-1 '],
    ['Leerzeichen innen', 'job 1'],
    ['Schraegstrich', 'job/1'],
    ['Punkt', 'job.1'],
    ['Prozent', 'job%201'],
    ['Steuerzeichen', 'job-1\u0007'],
    ['Zeilenumbruch', 'job-1\n'],
    ['65 Zeichen', 'a'.repeat(65)],
    ['Zahl', 7],
    ['null', null],
    ['Objekt', { id: 'job-1' }],
    ['Secret Key', Keypair.random().secret()],
  ])('gilt nicht: %s', (_n, id) => {
    expect(parseJobId(id)).toBe('');
  });
});

describe('readMenuStateFromUrl mit Job-Pfad (SGF-11)', () => {
  afterEach(() => { window.history.replaceState({}, '', '/'); });
  it('gueltige ID: Detail', () => {
    window.history.replaceState({}, '', '/multisig/jobs/0123456789abcdef01234567');
    expect(readMenuStateFromUrl()).toMatchObject({ menuSelection: 'multisigJobs', activeJobId: '0123456789abcdef01234567' });
  });
  it.each([
    ['kodierte Leerzeichen', '/multisig/jobs/%20job-1%20'],
    ['Punkt', '/multisig/jobs/job.1'],
    ['zu lang', `/multisig/jobs/${'a'.repeat(65)}`],
  ])('ungueltige ID (%s): Jobliste ohne Detail', (_n, path) => {
    window.history.replaceState({}, '', path);
    expect(readMenuStateFromUrl()).toEqual({ menuSelection: 'multisigJobs', activeJobId: null, activeJobToken: null });
  });
});

describe('openMultisigJob mit ungueltiger ID (SGF-11)', () => {
  it('kein Sprung, gueltige ID springt', async () => {
    const { openMultisigJob } = await import('../../../components/multisig/multisigNavigation.js');
    const push = vi.spyOn(window.history, 'pushState');
    openMultisigJob(' job-1 ', 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    openMultisigJob('job/1');
    expect(push).not.toHaveBeenCalled();
    openMultisigJob('0123456789abcdef01234567');
    expect(push).toHaveBeenCalledTimes(1);
    push.mockRestore();
    window.history.replaceState({}, '', '/');
  });
});

// Review SGG-10: gemeinsame Regel fuer die Antwort einer Jobanlage in allen Anlagewegen.
export const CREATED_ID_FORMS = [
  ['Node UUID', '3f2b8c1e-9d4a-4b7e-8c21-5a6f0e9d1b37'],
  ['Node Rueckfall', 'lq8x2k-9f3a1b2c'],
  ['PHP 24 Hex', '0123456789abcdef01234567'],
];
describe('readCreatedJobId (SGG-10)', () => {
  it.each(CREATED_ID_FORMS)('gilt: %s als id und als jobId', (_n, id) => {
    expect(readCreatedJobId({ id })).toBe(id);
    expect(readCreatedJobId({ jobId: id })).toBe(id);
    expect(readCreatedJobId({ id, jobId: id })).toBe(id);
  });
  it.each([
    ['leeres Objekt', {}],
    ['null', null],
    ['Array', [{ id: 'job-1' }]],
    ['ID kein Text', { id: 7 }],
    ['leere ID', { id: '  ' }],
    ['Leerzeichen am Rand', { id: ' job-1 ' }],
    ['widerspruechliche IDs', { id: 'job-1', jobId: 'job-9' }],
    ['ungueltige id, gueltige jobId', { id: 'job 1', jobId: 'job-1' }],
  ])('gilt nicht: %s', (_n, data) => {
    expect(readCreatedJobId(data)).toBe('');
  });
});
