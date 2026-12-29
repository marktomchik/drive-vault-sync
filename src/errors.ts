import { GoogleApiError, isNetworkError } from "./googleRequest";
import { t } from "./strings";

/**
 * Says what happened and what to do next. Messages written by this plugin already do; this one translates what comes
 * from the system or from Obsidian. The original text still goes to the sync log.
 */
export function explainError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof GoogleApiError) return message;
  if (isNetworkError(error)) {
    return t("googleDriveCannotBeReachedYour");
  }
  if (/ENOSPC|no space left/i.test(message)) {
    return t("thereIsNoFreeSpaceLeft");
  }
  if (/\b(EBUSY|EPERM|EACCES)\b|permission denied/i.test(message)) {
    return t("thisDeviceDoesNotLetObsidian");
  }
  if (/ENAMETOOLONG/i.test(message)) {
    return t("theFileNameOrItsFolder");
  }
  if (/\bENOENT\b/.test(message)) {
    return t("theFileWasMovedOrDeleted");
  }
  if (/out of memory|allocation failed|invalid (array|string|typed array) (buffer )?length/i.test(message)) {
    return t("theFileIsTooLargeFor");
  }
  if (error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError || error instanceof SyntaxError) {
    return t("somethingUnexpectedWentWrong", { message });
  }
  return message;
}
