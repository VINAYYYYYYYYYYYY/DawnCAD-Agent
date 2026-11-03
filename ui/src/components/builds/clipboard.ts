import { copyText } from '../../lib/clipboard';
import { toastError, toastSuccess } from '../shared/Toast';

/** Copy a reported value and say exactly what was copied. */
export async function copyReportedText(text: string, label: string): Promise<void> {
  try {
    await copyText(text);
    toastSuccess(`Copied ${label}`);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    toastError(`Copy failed: ${reason}`);
  }
}
