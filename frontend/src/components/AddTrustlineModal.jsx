import React, { useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import DialogShell from './ui/DialogShell.jsx';
import { btnClass } from './ui/buttonStyles.js';

function AddTrustlineModal({ onSubmit, onCancel, initialCode = '', initialIssuer = '' }) {
  const { t } = useTranslation(['trustline', 'errors']);
  const [code, setCode] = useState(initialCode);
  const [issuer, setIssuer] = useState(initialIssuer);
  const [limit, setLimit] = useState('1000000');
  const [error, setError] = useState('');
  const assetCodeInputRef = useRef(null);

  // Anfangsfokus im Feld Asset-Code setzt DialogShell (initialFocusRef). Eingabe, noch nichts signiert.
  const handleSubmit = () => {
    const trimmedCode = String(code ?? '').trim();
    const trimmedIssuer = String(issuer ?? '').trim();
    const trimmedLimit = String(limit ?? '').trim();
    const limitNum = parseFloat(trimmedLimit);

    const codeOk = !!trimmedCode;
    const issuerOk = !!trimmedIssuer;
    const limitOk = Number.isFinite(limitNum) && limitNum > 0;

    if (import.meta.env.MODE !== 'production') {
      console.debug('[AddTrustline validate:minimal]', {
        code: trimmedCode,
        issuer: trimmedIssuer,
        limit: trimmedLimit,
        checks: { codeOk, issuerOk, limitOk },
        rawTypes: { code: typeof code, issuer: typeof issuer, limit: typeof limit }
      });
    }

    if (!codeOk || !issuerOk || !limitOk) {
      setError(t('errors:submitTransaction.failed.trustlines.invalidInput', 'Ungültige Eingabe'));
      return;
    }

    setError('');
    onSubmit({ code: trimmedCode, issuer: trimmedIssuer, limit: trimmedLimit });
  };

  return (
    <DialogShell
      title={t('trustline:add.title')}
      onClose={onCancel}
      initialFocusRef={assetCodeInputRef}
      testId="add-trustline-modal"
      actions={(
        <>
          <button type="button" onClick={onCancel} className={btnClass('secondary')}>
            {t('trustline:add.cancel')}
          </button>
          <button type="button" onClick={handleSubmit} className={btnClass('primary')}>
            {t('trustline:add.submit')}
          </button>
        </>
      )}
    >
        {error && <div className="mb-2 text-xs text-red-700">{error}</div>}
        <div className="space-y-3">
          <div>
            <label className="block text-sm font-semibold mb-1">{t('trustline:add.assetCodeLabel')}</label>
            <input
              ref={assetCodeInputRef}
              type="text"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder={t('trustline:add.assetCodePlaceholder')}
              className="w-full border rounded-sm px-2 py-1"
            />
            <p className="text-xs text-gray-600 dark:text-gray-400 mt-1">{t('trustline:add.assetCodeHelp')}</p>
          </div>
          <div>
            <label className="block text-sm font-semibold mb-1">{t('trustline:add.issuerLabel')}</label>
            <input
              type="text"
              value={issuer}
              onChange={(e) => setIssuer(e.target.value)}
              placeholder={t('trustline:add.issuerPlaceholder')}
              className="w-full border rounded-sm px-2 py-1"
            />
            <p className="text-xs text-gray-600 dark:text-gray-400 mt-1">{t('trustline:add.issuerHelp')}</p>
          </div>
          <div>
            <label className="block text-sm font-semibold mb-1">{t('trustline:add.limitLabel')}</label>
            <input
              type="number"
              min="0"
              step="0.0000001"
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
              placeholder={t('trustline:add.limitPlaceholder')}
              className="w-full border rounded-sm px-2 py-1"
            />
            <p className="text-xs text-gray-600 dark:text-gray-400 mt-1">{t('trustline:add.limitHelp')}</p>
          </div>
        </div>
    </DialogShell>
  );
}

export default AddTrustlineModal;
