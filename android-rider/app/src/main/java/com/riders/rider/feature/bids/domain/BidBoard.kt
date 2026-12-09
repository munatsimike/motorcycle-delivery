package com.riders.rider.feature.bids.domain

import com.riders.rider.core.network.DeliveryEstimate
import com.riders.rider.core.network.ApiError
import com.riders.rider.core.network.text
import java.time.Instant
import com.riders.rider.core.network.OfferResponse
import com.riders.rider.core.network.ParcelResponse
import com.riders.rider.core.network.StopResponse
import com.riders.rider.feature.offers.domain.AWAITING_CUSTOMER
import com.riders.rider.feature.offers.domain.leavesAcceptUnresolved
import com.riders.rider.feature.offers.domain.offerSentConfirmation
import com.riders.rider.feature.offers.domain.searchAttemptKey
import kotlinx.serialization.Serializable

const val EXPRESS_BIDS_UNAVAILABLE = "New offers are unavailable while an Urgent delivery is active."
const val BID_AMOUNT_INVALID = "Enter an offer amount."
const val MARKETPLACE_DISABLED = "Bidding is not available"
const val OFFERS_NOT_AVAILABLE = "Offers are not available"
const val BID_LIST_UNAVAILABLE = "Your existing offers could not be loaded. Try again before sending another offer."
const val REQUEST_NO_LONGER_OPEN = "This request is no longer open for offers."
const val REQUEST_NO_LONGER_AVAILABLE = "This request is no longer available."
const val AWAITING_CUSTOMER_RESPONSE = "Awaiting customer response"

@Serializable
data class BidAttempt(
    val deliveryId: String,
    val amountCents: Int,
    val key: String,
    val searchStartedAt: String? = null,
)

data class OpenBidRequest(
    val id: String,
    val serviceClass: String?,
    val deliverBy: String?,
    val searchStartedAt: String? = null,
    val offerResponseExpiresAt: String? = null,
    val suggestedPrice: String?,
    val offeredPrice: String? = null,
    val pickupAddress: String,
    val dropoffAddress: String,
    val pickupLandmark: String? = null,
    val dropoffLandmark: String? = null,
    val pickupLatitude: String? = null,
    val pickupLongitude: String? = null,
    val dropoffLatitude: String? = null,
    val dropoffLongitude: String? = null,
    val parcelDescription: String,
    val parcelSize: String,
    val distanceMeters: Int? = null,
    val pricingVersion: Int? = null,
    val estimate: DeliveryEstimate? = null,
    val currency: String? = null,
    val paymentMethod: String? = null,
    val dispatchRadiusMetres: Int? = null,
    val searchExpiresAt: String? = null,
)

data class OwnBid(
    val bidId: String,
    val deliveryId: String,
    val amount: String,
    val currency: String,
    val status: String,
    val createdAt: String,
    val updatedAt: String? = null,
    val serviceClass: String?,
    val pickupAddress: String,
    val dropoffAddress: String,
    val deliverBy: String?,
    val parcelDescription: String = "",
    val suggestedPrice: String? = null,
    val distanceMeters: Int? = null,
    val pricingVersion: Int? = null,
    val estimate: DeliveryEstimate? = null,
    val pickupLandmark: String? = null,
    val dropoffLandmark: String? = null,
    val searchExpiresAt: String? = null,
    val offerResponseExpiresAt: String? = null,
)

enum class BidBoardPhase {
    Loading,
    Failed,
    Empty,
    Ready,
}

enum class BidFailureKind {
    Network,
    Authentication,
    MarketplaceDisabled,
    Request,
}

class BidSubmitGate {
    private val inFlight = mutableSetOf<String>()

    fun tryStart(id: String): Boolean = inFlight.add(id)

    fun finish(id: String) {
        inFlight.remove(id)
    }
}

fun bidAmountCents(raw: String): Int? {
    val text = raw.trim()
    if (!Regex("""\d+(\.\d{1,2})?""").matches(text)) {
        return null
    }
    val parts = text.split('.')
    val dollars = parts[0].toLongOrNull() ?: return null
    val centsPart = parts.getOrNull(1)?.padEnd(2, '0')?.toIntOrNull() ?: 0
    if (dollars > Int.MAX_VALUE / 100L) return null
    val cents = dollars * 100 + centsPart
    if (cents <= 0 || cents > Int.MAX_VALUE) {
        return null
    }
    return cents.toInt()
}

fun formatBidDollars(amountCents: Int): String {
    val whole = amountCents / 100
    val fraction = (amountCents % 100).toString().padStart(2, '0')
    return "$whole.$fraction"
}

fun nextBidAttempt(
    existing: BidAttempt?, deliveryId: String, amountCents: Int, freshKey: String,
    searchStartedAt: String? = null,
): BidAttempt {
    if (existing != null && existing.deliveryId == deliveryId) {
        // Preserve unresolved retries within a search. A confirmed later search has its own key.
        val previous = existing.searchStartedAt?.let { runCatching { Instant.parse(it) }.getOrNull() }
        val current = searchStartedAt?.let { runCatching { Instant.parse(it) }.getOrNull() }
        if (previous == null || current == null || !current.isAfter(previous)) {
            return if (previous == null && current != null) existing.copy(searchStartedAt = searchStartedAt) else existing
        }
    }
    return BidAttempt(deliveryId, amountCents, freshKey, searchStartedAt)
}

fun bidRetryAmountProblem(attempt: BidAttempt, requestedCents: Int): String? =
    if (attempt.amountCents == requestedCents) null else
        "Your previous offer of ${formatBidDollars(attempt.amountCents)} is unresolved. Retry that amount before changing it."

fun bidAttemptAfterRefresh(existing: BidAttempt?, bids: List<OwnBid>): BidAttempt? {
    if (existing == null) {
        return null
    }
    val amount = formatBidDollars(existing.amountCents)
    val recorded = bids.any { bid -> bid.deliveryId == existing.deliveryId && bid.amount == amount && bidBelongsToSearch(bid, existing.searchStartedAt) }
    return if (recorded) null else existing
}

const val RECENT_BID_WINDOW_MS = 24L * 60L * 60L * 1000L

fun visibleBids(
    serverBids: List<OwnBid>,
    @Suppress("UNUSED_PARAMETER") pending: BidAttempt?,
    nowMillis: Long = System.currentTimeMillis(),
): List<OwnBid> = serverBids.filter { bid ->
    bid.status == "OPEN" || bid.status == "ACCEPTED" || bidIsRecent(bid, nowMillis)
}

fun bidIsRecent(bid: OwnBid, nowMillis: Long): Boolean {
    val stamp = bidTimeMillis(bid.updatedAt) ?: bidTimeMillis(bid.createdAt) ?: return true
    return nowMillis - stamp <= RECENT_BID_WINDOW_MS
}

private fun bidTimeMillis(value: String?): Long? {
    val raw = value?.trim().orEmpty()
    if (raw.isEmpty()) {
        return null
    }
    return runCatching { Instant.parse(raw).toEpochMilli() }.getOrNull()
}

fun newBidsUnavailable(@Suppress("UNUSED_PARAMETER") serviceClasses: List<String?>): Boolean = false

fun bidCanWithdraw(status: String): Boolean = status == "OPEN"

fun acceptedBidNeedsRiderConfirmation(): Boolean = false

fun bidStatusLabel(status: String): String = when (status) {
    "OPEN" -> "Open"
    "WITHDRAWN" -> "Withdrawn"
    "ACCEPTED" -> "Accepted"
    "SUPERSEDED" -> "Not selected"
    "EXPIRED" -> "Expired"
    else -> status
}

fun bidOutcome(
    status: String,
    serviceClass: String? = null,
    currency: String? = null,
    amount: String? = null,
): String? = when {
    status == "ACCEPTED" && serviceClass == "EXPRESS" -> "You've been selected!"
    status == "ACCEPTED" -> "Your offer was accepted."
    status == "SUPERSEDED" && serviceClass == "EXPRESS" -> "Not selected — another rider was chosen."
    status == "SUPERSEDED" -> "Another rider was chosen."
    status == "EXPIRED" -> "This offer has expired."
    status == "OPEN" && !amount.isNullOrBlank() -> offerSentConfirmation(currency ?: "USD", amount)
    status == "OPEN" -> AWAITING_CUSTOMER
    else -> null
}

fun resolvedSubmittedAmount(serverBids: List<OwnBid>, deliveryId: String, optimistic: String?): String? {
    return openBidFor(serverBids, deliveryId)?.amount ?: optimistic?.takeIf { it.isNotBlank() }
}

/** A reopened delivery retains its id, but an offer from before this search is not current. */
fun bidBelongsToSearch(bid: OwnBid, searchStartedAt: String?): Boolean {
    val start = searchStartedAt?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: return true
    val created = runCatching { Instant.parse(bid.createdAt) }.getOrNull() ?: return true
    return !created.isBefore(start)
}

fun openBidForRequest(bids: List<OwnBid>, deliveryId: String, searchStartedAt: String?): OwnBid? =
    bids.firstOrNull { it.deliveryId == deliveryId && it.status == "OPEN" && bidBelongsToSearch(it, searchStartedAt) }

fun submittedAmountForRequest(offer: OfferResponse, serverBids: List<OwnBid>, optimistic: Map<String, String>): String? =
    openBidForRequest(serverBids, offer.deliveryId, offer.searchStartedAt)?.amount
        ?: optimistic[searchAttemptKey(offer.deliveryId, offer.searchExpiresAt)]?.takeIf { it.isNotBlank() }

fun requestStillNeedsOffer(offer: OfferResponse, serverBids: List<OwnBid>, optimistic: Map<String, String> = emptyMap()): Boolean =
    submittedAmountForRequest(offer, serverBids, optimistic) == null

fun requestStillNeedsOffer(deliveryId: String, serverBids: List<OwnBid>, optimistic: Map<String, String> = emptyMap()): Boolean {
    return resolvedSubmittedAmount(serverBids, deliveryId, optimistic[deliveryId]) == null
}

fun optimisticAmountsAfterServerRefresh(optimistic: Map<String, String>, serverBids: List<OwnBid>): Map<String, String> {
    return optimistic.filterKeys { deliveryId -> openBidFor(serverBids, deliveryId) == null }
}

fun viewDetailsOpensActiveDeliveries(@Suppress("UNUSED_PARAMETER") status: String?): Boolean = false

fun opensAcceptedDelivery(@Suppress("UNUSED_PARAMETER") status: String): Boolean = false

fun offerServiceLabel(serviceClass: String?): String? = when (serviceClass) {
    "EXPRESS" -> "Urgent"
    "FLEXIBLE" -> "Flexible"
    else -> null
}

fun offerListStatus(status: String): String = when (status) {
    "ACCEPTED" -> "Accepted"
    "SUPERSEDED" -> "Not selected"
    "OPEN" -> "Waiting"
    "WITHDRAWN" -> "Withdrawn"
    "EXPIRED" -> "Expired"
    else -> bidStatusLabel(status)
}

fun homeAndMyOffersMatch(home: OwnBid?, listed: OwnBid?): Boolean {
    return home?.bidId == listed?.bidId && home?.amount == listed?.amount && home?.status == listed?.status
}

fun availableRequests(
    @Suppress("UNUSED_PARAMETER") offers: List<OfferResponse>,
    requests: List<OpenBidRequest>,
): List<OfferResponse> = requests.mapNotNull { bidRequestOffer(it) }

fun bidRequestOffer(request: OpenBidRequest): OfferResponse? {
    if (request.serviceClass != "EXPRESS" && request.serviceClass != "FLEXIBLE") {
        return null
    }
    // Keep the original search deadline visible to riders. The customer's
    // decision deadline may extend the actual bidding window after search ends.
    val searchDeadline = request.searchExpiresAt
    val deadline = riderMarketplaceDeadline(searchDeadline, request.offerResponseExpiresAt, request.deliverBy)
    val customerOffer = request.offeredPrice?.trim().orEmpty()
    val price = customerOffer.ifEmpty { request.suggestedPrice?.trim().orEmpty() }
    val currency = request.currency?.trim().orEmpty().ifEmpty { "USD" }
    return OfferResponse(
        assignmentId = "request:${request.id}",
        deliveryId = request.id,
        expiresAt = deadline.orEmpty(),
        searchExpiresAt = searchDeadline,
        searchStartedAt = request.searchStartedAt,
        offeredPrice = price,
        currency = currency,
        payer = "",
        paymentMethod = request.paymentMethod?.trim().orEmpty(),
        parcel = ParcelResponse(description = request.parcelDescription, size = request.parcelSize),
        pickup = StopResponse(
            address = request.pickupAddress,
            latitude = request.pickupLatitude,
            longitude = request.pickupLongitude,
            landmark = request.pickupLandmark,
            contactName = "",
            contactPhone = "",
        ),
        dropoff = StopResponse(
            address = request.dropoffAddress,
            latitude = request.dropoffLatitude,
            longitude = request.dropoffLongitude,
            landmark = request.dropoffLandmark,
            contactName = "",
            contactPhone = "",
        ),
        serviceClass = request.serviceClass,
        distanceMeters = request.distanceMeters,
        pricingVersion = request.pricingVersion,
        estimate = request.estimate,
        dispatchRadiusMetres = request.dispatchRadiusMetres,
    )
}

fun riderMarketplaceDeadline(searchExpiresAt: String?, selectionExpiresAt: String?, deliverBy: String?): String? {
    val deadline = selectionExpiresAt ?: searchExpiresAt ?: return null
    val end = runCatching { Instant.parse(deadline) }.getOrNull() ?: return null
    val hardEnd = deliverBy?.let { runCatching { Instant.parse(it) }.getOrNull() }
    return if (hardEnd != null && hardEnd < end) deliverBy else deadline
}

fun marketplaceBidButtonsVisible(serviceClass: String?, ownBidsKnown: Boolean, failure: String?): Boolean {
    if (serviceClass != "EXPRESS" && serviceClass != "FLEXIBLE") {
        return true
    }
    if (!ownBidsKnown) {
        return false
    }
    return failure != MARKETPLACE_DISABLED
        && failure != OFFERS_NOT_AVAILABLE
        && failure != BID_LIST_UNAVAILABLE
        && failure != "This delivery is not open for bids"
        && failure != "The bidding window has closed"
}

fun bidListProblemMessage(error: ApiError): String {
    return if (error is ApiError.Unexpected && error.message == MARKETPLACE_DISABLED) {
        OFFERS_NOT_AVAILABLE
    } else {
        BID_LIST_UNAVAILABLE
    }
}

fun displayedBidProblem(hasMarketplaceRequest: Boolean, listProblem: String?, submitProblem: String?): String? {
    val submitted = when (submitProblem) {
        "This delivery is not open for bids", "The bidding window has closed" -> REQUEST_NO_LONGER_OPEN
        else -> submitProblem
    }
    if (!submitted.isNullOrBlank()) {
        return submitted
    }
    return if (hasMarketplaceRequest) listProblem else null
}

fun requestDistanceLabel(meters: Int?): String? {
    if (meters == null || meters < 0) {
        return null
    }
    if (meters < 1000) {
        return "Distance $meters m"
    }
    val whole = meters / 1000
    val tenth = (meters % 1000) / 100
    return "Distance $whole.$tenth km"
}

fun suggestedPriceLabel(amount: String?, currency: String = "USD"): String? {
    val value = amount?.trim().orEmpty()
    if (value.isEmpty()) {
        return null
    }
    return "Suggested price ${com.riders.rider.feature.offers.domain.requestAmountLabel(currency, value)}"
}

fun openBidFor(bids: List<OwnBid>, deliveryId: String): OwnBid? {
    return bids.firstOrNull { it.deliveryId == deliveryId && it.status == "OPEN" }
}

fun pendingBids(bids: List<OwnBid>): List<OwnBid> = bids.filter { it.status == "OPEN" }

fun newMarketplaceOffers(
    offers: List<OfferResponse>,
    bids: List<OwnBid>,
    optimistic: Map<String, String> = emptyMap(),
): List<OfferResponse> = offers.filter { requestStillNeedsOffer(it, bids, optimistic) }

fun homeNewRequestCount(requests: List<OpenBidRequest>, bids: List<OwnBid>): Int {
    return newMarketplaceOffers(availableRequests(emptyList(), requests), bids).size
}

fun notificationBidRequest(requests: List<OfferResponse>, tappedId: String): OfferResponse? {
    val id = tappedId.trim()
    if (id.isEmpty()) {
        return null
    }
    return requests.firstOrNull { offer ->
        offer.assignmentId == id || offer.deliveryId == id || offer.assignmentId == "request:$id"
    }
}

fun bidBoardPhase(loading: Boolean, requestCount: Int, bidCount: Int, error: String?): BidBoardPhase {
    if (loading && requestCount == 0 && bidCount == 0 && error == null) {
        return BidBoardPhase.Loading
    }
    if (error != null && requestCount == 0 && bidCount == 0) {
        return BidBoardPhase.Failed
    }
    if (requestCount == 0 && bidCount == 0) {
        return BidBoardPhase.Empty
    }
    return BidBoardPhase.Ready
}

data class BidRejection(val message: String, val refreshRequests: Boolean)

/** A geographic or closed-request rejection is safe to show. Network failures stay retryable. */
fun bidRejectionForRider(error: ApiError): BidRejection {
    when (error) {
        ApiError.Network, ApiError.Timeout -> return BidRejection(error.text(), refreshRequests = false)
        is ApiError.Conflict -> {
            val message = error.message.trim()
            val technical = message.contains("Exception") || message.contains("\n") || message.length > 180
            val unavailable = message.equals("This request is no longer available", ignoreCase = true)
                || message.contains("no longer", ignoreCase = true)
                || message.contains("not open", ignoreCase = true)
                || message.contains("bidding window", ignoreCase = true)
            if (technical) {
                return BidRejection("Your offer could not be sent. Try again.", refreshRequests = false)
            }
            if (unavailable) {
                return BidRejection(REQUEST_NO_LONGER_AVAILABLE, refreshRequests = true)
            }
            return BidRejection(message, refreshRequests = false)
        }
        is ApiError.Unexpected -> {
            val shown = error.text()
            val technical = shown.contains("Exception") || shown.contains("Internal server", ignoreCase = true)
            return BidRejection(
                if (technical) "Your offer could not be sent. Try again." else shown,
                refreshRequests = false,
            )
        }
        else -> return BidRejection(error.text(), refreshRequests = false)
    }
}

fun bidFailureKind(error: ApiError): BidFailureKind = when (error) {
    ApiError.Network, ApiError.Timeout -> BidFailureKind.Network
    ApiError.SessionEnded, ApiError.SignedInElsewhere, ApiError.Forbidden -> BidFailureKind.Authentication
    is ApiError.Unexpected -> if (error.message == MARKETPLACE_DISABLED) {
        BidFailureKind.MarketplaceDisabled
    } else {
        BidFailureKind.Request
    }
    else -> BidFailureKind.Request
}

fun keepsBidAttempt(error: ApiError): Boolean = error.leavesAcceptUnresolved()
