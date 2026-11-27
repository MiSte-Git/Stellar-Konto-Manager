// Per join('transactions') eingebettete Transaktion eines Horizon-Datensatzes (Buendel 3, rec.transaction.memo).
// Das stellar-sdk macht aus dem Link `transaction` eine Lazy-Funktion; die eingebetteten Daten liegen in
// `transaction_attr`. Ohne SDK (rohes fetch) steht das Objekt direkt in `transaction`. Wer nur
// `record.transaction.memo` liest, bekommt beim SDK nichts und laedt jedes Memo einzeln nach.
// Ergebnis: das Transaktionsobjekt oder null, wenn nichts eingebettet ist (dann nachladen).
export function joinedTransaction(record) {
  if (record?.transaction_attr && typeof record.transaction_attr === 'object') return record.transaction_attr;
  if (record?.transaction && typeof record.transaction === 'object') return record.transaction;
  return null;
}

/** Memo der eingebetteten Transaktion als Text ('' ohne Memo), oder null, wenn nichts eingebettet ist. */
export function joinedMemo(record) {
  const tx = joinedTransaction(record);
  if (!tx) return null;
  return tx.memo != null ? String(tx.memo) : '';
}

/** Memo-Typ der eingebetteten Transaktion ('none' ohne Memo), oder '' wenn nichts eingebettet ist. */
export function joinedMemoType(record) {
  return String(joinedTransaction(record)?.memo_type || '');
}
