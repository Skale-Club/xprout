import { allowPlayReviewAiRequest } from '../../ai/play-review-budget'
import type { KeyChoice } from '../../ai/billing-rules'
import { isPlayMode } from '../../google-play/request-context'
import { isPlayReviewTenantId } from '../../google-play/review-policy'
import { NativeBlogDefinitiveError } from './outcome'

export async function assertNativeBlogPaymentPolicy(scope: string | null, choice: KeyChoice): Promise<void> {
  if (isPlayReviewTenantId(scope) && (choice.keySource !== 'platform' || choice.billable)) {
    throw new NativeBlogDefinitiveError('This review restaurant can only use complimentary platform AI.')
  }
  if (choice.billable && await isPlayMode()) {
    throw new NativeBlogDefinitiveError('This AI operation would add a charge and is unavailable in the Android app.')
  }
}

export async function admitNativeBlogAiCall(scope: string | null, choice: KeyChoice): Promise<void> {
  await assertNativeBlogPaymentPolicy(scope, choice)
  if (scope && isPlayReviewTenantId(scope) && !await allowPlayReviewAiRequest(scope)) {
    throw new NativeBlogDefinitiveError('The review AI usage limit has been reached.')
  }
}
