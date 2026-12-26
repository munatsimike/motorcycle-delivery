package com.riders.rider.feature.wallet.data

import com.riders.rider.core.network.ApiResult
import com.riders.rider.core.network.EcocashAttemptPageResponse
import com.riders.rider.core.network.EcocashAttemptResponse
import com.riders.rider.core.network.EcocashChargeRequestBody
import com.riders.rider.core.network.EcocashChargeResponse
import com.riders.rider.core.network.RiderEarningsResponse
import com.riders.rider.core.network.RiderService
import com.riders.rider.core.network.WalletSummaryResponse
import com.riders.rider.core.network.apiCall
import com.riders.rider.feature.wallet.domain.EcocashAttemptView
import com.riders.rider.feature.wallet.domain.WalletEntry
import com.riders.rider.feature.wallet.domain.walletReceiptLabel
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow

data class WalletPage(
    val entries: List<WalletEntry>,
    val nextCursor: String?,
)

data class EcocashAttemptPage(
    val attempts: List<EcocashAttemptView>,
    val nextCursor: String?,
)

@Singleton
class WalletRepository @Inject constructor(
    private val riders: RiderService,
) {
    private val updatesFlow = MutableSharedFlow<WalletSummaryResponse>(extraBufferCapacity = 1)
    val updates: SharedFlow<WalletSummaryResponse> = updatesFlow.asSharedFlow()

    suspend fun summary(): ApiResult<WalletSummaryResponse> {
        val result = apiCall { riders.wallet() }
        if (result is ApiResult.Ok) {
            updatesFlow.tryEmit(result.value)
        }
        return result
    }

    suspend fun earnings(
        period: String,
        currency: String,
        from: String? = null,
        to: String? = null,
    ): ApiResult<RiderEarningsResponse> {
        return apiCall { riders.earnings(period = period, currency = currency, from = from, to = to) }
    }

    suspend fun transactions(cursor: String?, currency: String = "USD"): ApiResult<WalletPage> {
        return when (val result = apiCall { riders.walletTransactions(limit = PAGE_SIZE, cursor = cursor, currency = currency) }) {
            is ApiResult.Ok -> ApiResult.Ok(
                WalletPage(
                    entries = result.value.transactions.map { row ->
                        WalletEntry(
                            id = row.id,
                            type = row.type,
                            amount = row.amount,
                            balanceAfter = row.balanceAfter,
                            currency = row.currency,
                            createdAt = row.createdAt,
                            reason = row.reason?.takeIf { it.isNotBlank() },
                            method = row.payment?.method,
                            receipt = walletReceiptLabel(
                                row.payment?.ecocashReference,
                                row.payment?.externalReceiptNumber,
                                row.payment?.internalReceiptId,
                            ),
                        )
                    },
                    nextCursor = result.value.nextCursor?.takeIf { it.isNotBlank() },
                ),
            )
            is ApiResult.Err -> result
        }
    }

    suspend fun ecocashAttempts(cursor: String?): ApiResult<EcocashAttemptPage> {
        return when (val result = apiCall { riders.ecocashAttempts(limit = PAGE_SIZE, cursor = cursor) }) {
            is ApiResult.Ok -> ApiResult.Ok(result.value.toPage())
            is ApiResult.Err -> result
        }
    }

    suspend fun chargeEcocash(key: String, amount: String, endUserId: String): ApiResult<EcocashChargeResponse> {
        return apiCall {
            riders.chargeEcocash(key, EcocashChargeRequestBody(amount = amount, endUserId = endUserId, currency = "USD"))
        }
    }

    suspend fun recoverEcocash(key: String, amount: String, endUserId: String): ApiResult<EcocashAttemptView> {
        return when (val result = apiCall {
            riders.recoverEcocash(key, EcocashChargeRequestBody(amount = amount, endUserId = endUserId, currency = "USD"))
        }) {
            is ApiResult.Ok -> ApiResult.Ok(result.value.toAttempt())
            is ApiResult.Err -> result
        }
    }

    suspend fun lookupEcocash(paymentId: String): ApiResult<EcocashChargeResponse> {
        return apiCall { riders.lookupEcocash(paymentId) }
    }

    private companion object {
        const val PAGE_SIZE = 20
    }
}

private fun EcocashAttemptResponse.toAttempt(): EcocashAttemptView = EcocashAttemptView(
    paymentId = paymentId,
    state = state,
    amount = amount,
    currency = currency,
    createdAt = createdAt,
    referenceCode = referenceCode?.takeIf { it.isNotBlank() },
)

private fun EcocashAttemptPageResponse.toPage(): EcocashAttemptPage = EcocashAttemptPage(
    attempts = attempts.map { row ->
        EcocashAttemptView(
            paymentId = row.paymentId,
            state = row.state,
            amount = row.amount,
            currency = row.currency,
            createdAt = row.createdAt,
            referenceCode = row.referenceCode?.takeIf { it.isNotBlank() },
        )
    },
    nextCursor = nextCursor?.takeIf { it.isNotBlank() },
)
