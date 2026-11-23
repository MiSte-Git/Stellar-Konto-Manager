// Zeitlimit fuer das Anlegen eines Multisig-Jobs beim Backend (Review DC-3). Ohne Antwort ist offen, ob der Job
// angelegt wurde: Aufrufer zeigen dann multisig:errors.jobCreateTimeout (zuerst die Job-Liste pruefen) und legen nicht
// still neu an.
export const JOB_CREATE_TIMEOUT_MS = 30000;
