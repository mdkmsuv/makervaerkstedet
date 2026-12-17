const PRINT_CAPABILITY = 'print-job-v1';
const MAX_STL_BYTES = 25 * 1024 * 1024;

export function canSubmitPrint() {
  const capabilities = globalThis.ElevhubApp?.capabilities;
  return ['required', 'optional'].some(group =>
    Array.isArray(capabilities?.[group]) && capabilities[group].includes(PRINT_CAPABILITY));
}

class PrintSubmissionError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function unknownReceipt() {
  return new PrintSubmissionError('unknown', 'Vi ved ikke, om modellen kom frem. Få hjælp af en voksen.');
}

export async function submitPrint({stl, filename, requestId, activity}) {
  if (!canSubmitPrint()) {
    throw new PrintSubmissionError('unavailable', 'Hent STL-filen, og få hjælp af en voksen til at printe den.');
  }
  const size = stl instanceof Blob ? stl.size : stl instanceof ArrayBuffer ? stl.byteLength : 0;
  if (!size || size > MAX_STL_BYTES) {
    throw new PrintSubmissionError('invalid', 'Modellen skal være en STL-fil på højst 25 MB.');
  }
  if (activity !== 'fri' && activity !== 'akvarium') {
    throw new PrintSubmissionError('invalid', 'Åbn print i den aktuelle aktivitet.');
  }
  if (typeof filename !== 'string' || filename.length > 500 || !/\.stl$/i.test(filename)
      || /[\x00-\x1f\\/]/.test(filename) || typeof requestId !== 'string' || !/^[A-Za-z0-9-]{16,80}$/.test(requestId)) {
    throw new PrintSubmissionError('invalid', 'Modellen har brug for et gyldigt navn og afleveringsnummer.');
  }

  let response;
  try {
    response = await fetch('/api/jobs', {
      method: 'POST',
      body: stl,
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(45000),
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Filename': encodeURIComponent(filename),
        'X-Request-ID': requestId,
        'X-Tegnprint-Mode': activity,
      },
    });
  } catch {
    throw unknownReceipt();
  }

  if (response.status === 423) {
    throw new PrintSubmissionError('closed', 'Læreren har lukket for print. Din tegning er stadig åben.');
  }
  if (response.status === 429) {
    throw new PrintSubmissionError('rejected', 'Der er travlt i printkøen. Vent lidt, og prøv igen.');
  }
  if (response.status >= 400 && response.status < 500) {
    throw new PrintSubmissionError('rejected', 'Printkøen kunne ikke tage imod modellen. Din tegning er stadig åben.');
  }
  const receipt = await response.json().catch(() => null);
  if (response.status === 202 && receipt?.queued === true) {
    return {state: 'waiting', message: 'Gemt på computeren. Modellen sendes, når der er forbindelse til printkøen.'};
  }
  if ([200, 201].includes(response.status) && typeof receipt?.id === 'string' && /^[a-f0-9]{32}$/.test(receipt.id)) {
    return {state: 'received', id: receipt.id, message: 'Din model er i printkøen.'};
  }
  throw unknownReceipt();
}
