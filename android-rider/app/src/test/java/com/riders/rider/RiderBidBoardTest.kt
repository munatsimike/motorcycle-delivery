package com.riders.rider

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import com.riders.rider.core.network.ApiError
import com.riders.rider.core.network.ApiJson
import com.riders.rider.core.network.BidSubmissionRequest
import com.riders.rider.core.network.RiderService
import com.riders.rider.core.network.httpClient
import com.riders.rider.core.network.retrofit
import com.riders.rider.feature.bids.data.BidRepository
import com.riders.rider.feature.bids.presentation.pendingBidExpiryText
import com.riders.rider.feature.bids.domain.BID_AMOUNT_INVALID
import com.riders.rider.feature.bids.domain.BidAttempt
import com.riders.rider.feature.bids.domain.BidBoardPhase
import com.riders.rider.feature.bids.domain.BidFailureKind
import com.riders.rider.feature.bids.domain.BidSubmitGate
import com.riders.rider.feature.bids.domain.OwnBid
import com.riders.rider.feature.bids.domain.acceptedBidNeedsRiderConfirmation
import com.riders.rider.feature.bids.domain.bidAmountCents
import com.riders.rider.feature.bids.domain.bidAttemptAfterRefresh
import com.riders.rider.feature.bids.domain.bidBoardPhase
import com.riders.rider.feature.bids.domain.bidCanWithdraw
import com.riders.rider.feature.bids.domain.bidFailureKind
import com.riders.rider.feature.bids.domain.bidStatusLabel
import com.riders.rider.feature.bids.domain.formatBidDollars
import com.riders.rider.feature.bids.domain.keepsBidAttempt
import com.riders.rider.feature.bids.domain.newBidsUnavailable
import com.riders.rider.feature.bids.domain.nextBidAttempt
import com.riders.rider.feature.bids.domain.requestDistanceLabel
import com.riders.rider.feature.bids.domain.suggestedPriceLabel
import com.riders.rider.feature.bids.domain.OpenBidRequest
import com.riders.rider.core.network.OfferResponse
import com.riders.rider.core.network.ParcelResponse
import com.riders.rider.core.network.StopResponse
import com.riders.rider.feature.bids.domain.BID_LIST_UNAVAILABLE
import com.riders.rider.feature.bids.domain.MARKETPLACE_DISABLED
import com.riders.rider.feature.bids.domain.OFFERS_NOT_AVAILABLE
import com.riders.rider.feature.bids.domain.REQUEST_NO_LONGER_OPEN
import com.riders.rider.feature.bids.domain.AWAITING_CUSTOMER_RESPONSE
import com.riders.rider.feature.bids.domain.availableRequests
import com.riders.rider.feature.bids.domain.homeNewRequestCount
import com.riders.rider.feature.bids.domain.notificationBidRequest
import com.riders.rider.feature.bids.domain.newMarketplaceOffers
import com.riders.rider.feature.bids.domain.pendingBids
import com.riders.rider.feature.bids.domain.bidListProblemMessage
import com.riders.rider.feature.bids.domain.displayedBidProblem
import com.riders.rider.feature.bids.domain.marketplaceBidButtonsVisible
import com.riders.rider.feature.bids.domain.bidOutcome
import com.riders.rider.feature.bids.domain.homeAndMyOffersMatch
import com.riders.rider.feature.bids.domain.offerListStatus
import com.riders.rider.feature.bids.domain.offerServiceLabel
import com.riders.rider.feature.bids.domain.opensAcceptedDelivery
import com.riders.rider.feature.bids.domain.optimisticAmountsAfterServerRefresh
import com.riders.rider.feature.bids.domain.requestStillNeedsOffer
import com.riders.rider.feature.bids.domain.resolvedSubmittedAmount
import com.riders.rider.feature.bids.domain.viewDetailsOpensActiveDeliveries
import com.riders.rider.feature.bids.domain.visibleBids
import com.riders.rider.feature.offers.domain.offerStopDisplay
import com.riders.rider.feature.offers.domain.offerStopLine
import com.riders.rider.feature.offers.domain.bidSubmissionAfterResult
import com.riders.rider.feature.offers.domain.canAcceptOffer
import com.riders.rider.feature.offers.domain.canStartBidSubmit
import com.riders.rider.feature.offers.domain.opensDeliveriesAfterListedOffer
import com.riders.rider.feature.delivery.domain.CommittedParcel
import com.riders.rider.feature.delivery.domain.applyAssignmentRefresh
import com.riders.rider.feature.delivery.domain.committedAssignmentsForDisplay
import com.riders.rider.feature.delivery.domain.completedDeliveries
import com.riders.rider.feature.delivery.domain.parcelRoute
import com.riders.rider.feature.offers.domain.acceptedBidDeliveryId
import com.riders.rider.feature.offers.domain.notificationRequestCanOpen
import com.riders.rider.feature.offers.domain.RiderNoticeAction
import com.riders.rider.feature.offers.domain.canRemovePushDevice
import com.riders.rider.feature.offers.domain.parseRiderNotice
import com.riders.rider.feature.offers.domain.pushDeviceRemovedBeforeSession
import com.riders.rider.feature.offers.domain.riderNoticeAction
import com.riders.rider.feature.offers.domain.parseRiderOffer
import com.riders.rider.feature.offers.domain.riderOfferOpensV1Offers
import com.riders.rider.navigation.deliveriesShowsBidBoard
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.encodeToString
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RiderBidBoardTest {
    @Test
    fun onlyThePendingBidCountdownUsesTheErrorColor() {
        val errorColor = Color(0xFFD92D20)
        for ((display, time) in listOf("Expires in 1:21" to "1:21", "Extra Time 12:34" to "12:34", "Expires in 0:01" to "0:01")) {
            val text = pendingBidExpiryText(display, errorColor)
            val span = text.spanStyles.single()
            assertEquals(display, text.text)
            assertEquals(time, text.text.substring(span.start, span.end))
            assertEquals(errorColor, span.item.color)
            assertEquals(FontWeight.SemiBold, span.item.fontWeight)
        }
        val expired = pendingBidExpiryText("Expired", errorColor)
        assertEquals("Expired", expired.text)
        assertTrue(expired.spanStyles.isEmpty())
    }

    @Test
    fun ownBidDisplaysTheHintSeparatelyFromTheAddress() {
        val stop = offerStopDisplay("12 Samora Machel Avenue", "OPPOSITE OK")
        assertEquals("12 Samora Machel Avenue", stop.address)
        assertEquals("Opposite OK", stop.hint)
        assertNull(offerStopDisplay("12 Samora Machel Avenue", "Samora Machel Avenue").hint)
        assertNull(offerStopDisplay("12 Samora Machel Avenue", "  ").hint)
        assertEquals("12 Samora Machel Avenue, Opposite OK", offerStopLine("12 Samora Machel Avenue", "OPPOSITE OK"))
    }

    @Test
    fun pendingRefreshFindsOpenOffersBehindHistoricalPages() = runTest {
        val server = MockWebServer()
        server.start()
        try {
            server.enqueue(json(ownBidPageJson("recent-expired", "EXPIRED", "page-2")))
            server.enqueue(json(ownBidPageJson("old-withdrawn", "WITHDRAWN", "page-3")))
            server.enqueue(json(ownBidPageJson("older-open", "OPEN", null)))
            val repository = BidRepository(server.service())
            val result = repository.refreshOwnBids(null, scanAll = true)
            assertTrue(result is com.riders.rider.core.network.ApiResult.Ok)
            assertEquals(listOf("older-open"), pendingBids(repository.ownBidPageFlow.value.bids).map { it.bidId })
            assertNull(repository.ownBidPageFlow.value.nextCursor)
            assertNull(server.takeRequest().requestUrl?.queryParameter("cursor"))
            assertEquals("page-2", server.takeRequest().requestUrl?.queryParameter("cursor"))
            assertEquals("page-3", server.takeRequest().requestUrl?.queryParameter("cursor"))

            // A normal refresh revisits the known OPEN offer and sees its expiry.
            server.enqueue(json(ownBidPageJson("recent-expired", "EXPIRED", "page-2")))
            server.enqueue(json(ownBidPageJson("old-withdrawn", "WITHDRAWN", "page-3")))
            server.enqueue(json(ownBidPageJson("older-open", "EXPIRED", null)))
            assertTrue(repository.refreshOwnBids(null) is com.riders.rider.core.network.ApiResult.Ok)
            assertTrue(pendingBids(repository.ownBidPageFlow.value.bids).isEmpty())
            assertEquals(6, server.requestCount)

            // No OPEN offers remain: the next normal poll need not walk history.
            server.enqueue(json(ownBidPageJson("recent-expired", "EXPIRED", "page-2")))
            assertTrue(repository.refreshOwnBids(null) is com.riders.rider.core.network.ApiResult.Ok)
            assertEquals(7, server.requestCount)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun pendingRefreshRejectsRepeatedCursorWithoutPublishingPartialList() = runTest {
        val server = MockWebServer()
        server.start()
        try {
            server.enqueue(json(ownBidPageJson("first", "OPEN", "repeat")))
            server.enqueue(json(ownBidPageJson("second", "OPEN", "repeat")))
            val repository = BidRepository(server.service())
            val result = repository.refreshOwnBids(null, scanAll = true)
            assertTrue(result is com.riders.rider.core.network.ApiResult.Err)
            assertTrue(repository.ownBidPageFlow.value.bids.isEmpty())
            assertFalse(repository.ownBidsKnownFlow.value)
            assertEquals(2, server.requestCount)
        } finally {
            server.shutdown()
        }
    }

    private fun ownBidPageJson(id: String, status: String, cursor: String?): String {
        val next = cursor?.let { "\"$it\"" } ?: "null"
        return """{"bids":[{"bidId":"$id","deliveryId":"delivery-$id","amount":"5.00","currency":"USD","status":"$status","createdAt":"2026-11-27T10:00:00Z"}],"nextCursor":$next}"""
    }

    @Test
    fun aBidAmountMustBeAPositiveUsdValue() {
        listOf("4", "4.0", "4.00").forEach { assertEquals(400, bidAmountCents(it)) }
        listOf("4.5", "4.50").forEach { assertEquals(450, bidAmountCents(it)) }
        assertEquals(Int.MAX_VALUE, bidAmountCents("21474836.47"))
        assertNull(bidAmountCents("21474836.48"))
        assertNull(bidAmountCents("4."))
        assertEquals(1250, bidAmountCents("12.50"))
        assertEquals(1250, bidAmountCents("12.5"))
        assertNull(bidAmountCents(""))
        assertNull(bidAmountCents("0"))
        assertNull(bidAmountCents("0.00"))
        assertNull(bidAmountCents("-1"))
        assertNull(bidAmountCents("12.345"))
        assertEquals(BID_AMOUNT_INVALID, "Enter an offer amount.")
    }

    @Test
    fun anUncertainBidKeepsItsIdempotencyKeyAndPayload() {
        val first = nextBidAttempt(null, "delivery-1", 1500, "key-1")
        val retry = nextBidAttempt(first, "delivery-1", 1800, "key-2")
        assertEquals("key-1", retry.key)
        assertEquals(1500, retry.amountCents)
        assertEquals(first, bidAttemptAfterRefresh(first, emptyList()))
    }

    @Test
    fun aSecondTapDoesNotStartAnotherSubmission() {
        val gate = BidSubmitGate()
        assertTrue(gate.tryStart("delivery-1"))
        assertFalse(gate.tryStart("delivery-1"))
        gate.finish("delivery-1")
        assertTrue(gate.tryStart("delivery-1"))
    }

    @Test
    fun withdrawalIsOfferedOnlyForAnOpenBid() {
        assertTrue(bidCanWithdraw("OPEN"))
        assertFalse(bidCanWithdraw("ACCEPTED"))
        assertFalse(bidCanWithdraw("WITHDRAWN"))
        assertFalse(bidCanWithdraw("SUPERSEDED"))
        assertFalse(bidCanWithdraw("EXPIRED"))
        assertEquals("Open", bidStatusLabel("OPEN"))
        assertEquals("Accepted", bidStatusLabel("ACCEPTED"))
        assertEquals("Withdrawn", bidStatusLabel("WITHDRAWN"))
        assertEquals("Not selected", bidStatusLabel("SUPERSEDED"))
        assertEquals("Expired", bidStatusLabel("EXPIRED"))
    }

    @Test
    fun restartShowsTheServerBidList() {
        val server = listOf(ownBid("bid-1", "OPEN"))
        val pending = BidAttempt("delivery-1", 1000, "key-1")
        assertEquals(server, visibleBids(server, pending))
        assertNull(bidAttemptAfterRefresh(pending, server))
        val now = java.time.Instant.parse("2026-10-26T12:00:00.000Z").toEpochMilli()
        val recent = ownBid("bid-2", "SUPERSEDED").copy(updatedAt = "2026-10-26T10:00:00.000Z")
        val older = ownBid("bid-3", "EXPIRED").copy(updatedAt = "2026-10-24T10:00:00.000Z")
        val open = ownBid("bid-4", "OPEN").copy(updatedAt = "2026-10-20T10:00:00.000Z")
        val shown = visibleBids(listOf(recent, older, open), null, now)
        assertEquals(listOf(recent, open), shown)
        assertEquals("Your offer was accepted.", bidOutcome("ACCEPTED"))
        assertEquals("Another rider was chosen.", bidOutcome("SUPERSEDED"))
        assertEquals("You've been selected!", bidOutcome("ACCEPTED", "EXPRESS"))
        assertEquals("Not selected — another rider was chosen.", bidOutcome("SUPERSEDED", "EXPRESS"))
        assertEquals("This offer has expired.", bidOutcome("EXPIRED"))
        assertEquals(
            "Offer sent. Waiting for the customer to choose a rider.",
            bidOutcome("OPEN", "EXPRESS", "USD", "2.99"),
        )
        assertEquals(
            "Offer sent. Waiting for the customer to choose a rider.",
            bidOutcome("OPEN", "FLEXIBLE", "USD", "4.50"),
        )
        assertEquals("Awaiting customer", bidOutcome("OPEN"))
    }

    @Test
    fun anAcceptedBidJoinsTheAssignmentListWithoutRiderConfirmation() {
        val accepted = parcel("delivery-9", "FLEXIBLE")
        val shown = applyAssignmentRefresh(emptyList(), 1, 1, listOf(accepted))
        assertEquals("delivery-9", shown.single().deliveryId)
        assertEquals(shown, committedAssignmentsForDisplay(shown, "BUSY", true))
        assertFalse(acceptedBidNeedsRiderConfirmation())
        assertFalse(bidCanWithdraw("ACCEPTED"))
    }

    @Test
    fun anExpressAssignmentDoesNotBlockNewBids() {
        val flexible = parcel("delivery-1", "FLEXIBLE")
        val express = parcel("delivery-2", "EXPRESS")
        val live = listOf(flexible, express)
        assertFalse(newBidsUnavailable(live.map { it.serviceClass }))
        assertEquals(live, committedAssignmentsForDisplay(live, "BUSY", true))
        assertFalse(newBidsUnavailable(listOf(flexible.serviceClass)))
    }

    @Test
    fun bidSubmissionDoesNotSendAWalletCheck() = runTest {
        val server = MockWebServer()
        server.start()
        try {
            server.enqueue(json("""{"id":"bid-1","deliveryId":"delivery-1","amount":"12.50","amountCents":1250,"currency":"USD","status":"OPEN","createdAt":"2026-10-24T08:00:00.000Z","rider":{"id":"rider-1","name":"Rider"}}"""))
            val bids = BidRepository(server.service())
            bids.submit("delivery-1", 1250, "key-1", "ZWG")
            val recorded = server.takeRequest()
            assertEquals("/riders/me/bids", recorded.path)
            assertEquals("key-1", recorded.getHeader("Idempotency-Key"))
            assertEquals(
                ApiJson.encodeToString(BidSubmissionRequest("delivery-1", 1250, "ZWG")),
                recorded.body.readUtf8(),
            )
            assertFalse(recorded.path.orEmpty().contains("wallet"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun aLostResponseRetriesTheSameBid() = runTest {
        val server = MockWebServer()
        server.start()
        try {
            val body = """{"id":"bid-1","deliveryId":"delivery-1","amount":"12.50","amountCents":1250,"currency":"USD","status":"OPEN","createdAt":"2026-10-24T08:00:00.000Z"}"""
            server.enqueue(json(body))
            server.enqueue(json(body))
            val bids = BidRepository(server.service())
            val attempt = nextBidAttempt(null, "delivery-1", 1250, "key-1")
            bids.submit(attempt.deliveryId, attempt.amountCents, attempt.key, "USD")
            val retry = nextBidAttempt(attempt, attempt.deliveryId, 9999, "key-2")
            bids.submit(retry.deliveryId, retry.amountCents, retry.key, "USD")
            val first = server.takeRequest()
            val second = server.takeRequest()
            assertEquals(first.getHeader("Idempotency-Key"), second.getHeader("Idempotency-Key"))
            assertEquals(first.body.readUtf8(), second.body.readUtf8())
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun withdrawalPostsToTheRiderBid() = runTest {
        val server = MockWebServer()
        server.start()
        try {
            server.enqueue(json("""{"id":"bid-1","deliveryId":"delivery-1","amount":"12.50","amountCents":1250,"currency":"USD","status":"WITHDRAWN","createdAt":"2026-10-24T08:00:00.000Z"}"""))
            BidRepository(server.service()).withdraw("bid-1")
            val recorded = server.takeRequest()
            assertEquals("/riders/me/bids/bid-1/withdrawal", recorded.path)
            assertEquals("POST", recorded.method)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun anAcceptedBidNoticeOpensThatDelivery() {
        val accepted = parseRiderNotice(mapOf("type" to "v2_bid_accepted", "deliveryId" to "delivery-1", "assignmentId" to "assignment-1"))
        assertEquals("delivery-1", acceptedBidDeliveryId(accepted!!))
        assertEquals("delivery/delivery-1", parcelRoute(acceptedBidDeliveryId(accepted)!!))
        assertFalse(riderOfferOpensV1Offers(accepted))
        assertNull(parseRiderOffer(mapOf("type" to "v2_bid_accepted", "deliveryId" to "delivery-1")))
    }

    @Test
    fun aRiderOfferDoesNotOpenTheOfferInbox() {
        val offer = parseRiderNotice(mapOf(
            "type" to "rider_offer",
            "assignmentId" to "assignment-1",
            "deliveryId" to "delivery-1",
            "expiresAt" to "2026-10-24T08:05:00.000Z",
        ))
        assertFalse(riderOfferOpensV1Offers(offer!!))
        assertNull(acceptedBidDeliveryId(offer))
        assertFalse(deliveriesShowsBidBoard(null))
        val action = riderNoticeAction(offer)
        assertEquals("delivery-1", (action as RiderNoticeAction.ShowOffer).deliveryId)
        val openEnded = parseRiderNotice(mapOf("type" to "rider_offer", "deliveryId" to "delivery-2"))
        assertEquals("delivery-2", (riderNoticeAction(openEnded) as RiderNoticeAction.ShowOffer).deliveryId)
        assertFalse(notificationRequestCanOpen(listed = false, expiresAt = null, nowMillis = 0))
        assertFalse(notificationRequestCanOpen(listed = true, expiresAt = "2026-10-24T08:00:00.000Z", nowMillis = 1_900_000_000_000))
        assertTrue(notificationRequestCanOpen(listed = true, expiresAt = "", nowMillis = 1_900_000_000_000))
    }

    @Test
    fun approvalOpensHomeAndLogoutRemovesTheTokenBeforeTheSession() {
        val approved = parseRiderNotice(mapOf(
            "type" to "rider_account_approved",
            "approvedAt" to "2026-11-01T16:00:00.000Z",
        ))
        assertEquals("2026-11-01T16:00:00.000Z", (riderNoticeAction(approved) as RiderNoticeAction.ShowApproved).approvedAt)
        assertNull(parseRiderNotice(mapOf("type" to "rider_account_approved")))
        assertTrue(riderNoticeAction(null) is RiderNoticeAction.Ignore)
        assertTrue(pushDeviceRemovedBeforeSession())
        assertTrue(canRemovePushDevice(sessionPresent = true, token = "device-token"))
        assertFalse(canRemovePushDevice(sessionPresent = false, token = "device-token"))
        assertFalse(canRemovePushDevice(sessionPresent = true, token = " "))
    }

    @Test
    fun aMissedAcceptanceStillArrivesThroughTheAssignmentList() {
        val accepted = parcel("delivery-4", "FLEXIBLE")
        assertNull(parseRiderNotice(emptyMap()))
        val shown = applyAssignmentRefresh(emptyList(), 2, 2, listOf(accepted))
        assertEquals(listOf(accepted), shown)
    }

    @Test
    fun networkAndMarketplaceFailuresStayDistinct() {
        assertEquals(BidFailureKind.Network, bidFailureKind(ApiError.Network))
        assertEquals(BidFailureKind.Network, bidFailureKind(ApiError.Timeout))
        assertEquals(BidFailureKind.Authentication, bidFailureKind(ApiError.SessionEnded))
        assertEquals(BidFailureKind.MarketplaceDisabled, bidFailureKind(ApiError.Unexpected("Bidding is not available")))
        assertEquals(BidFailureKind.Request, bidFailureKind(ApiError.Conflict("The bidding window has closed")))
        assertTrue(keepsBidAttempt(ApiError.Timeout))
        assertFalse(keepsBidAttempt(ApiError.Conflict("This idempotency key was already used")))
    }

    @Test
    fun theBoardHasLoadingEmptyAndErrorStates() {
        assertEquals(BidBoardPhase.Loading, bidBoardPhase(loading = true, requestCount = 0, bidCount = 0, error = null))
        assertEquals(BidBoardPhase.Empty, bidBoardPhase(loading = false, requestCount = 0, bidCount = 0, error = null))
        assertEquals(BidBoardPhase.Failed, bidBoardPhase(loading = false, requestCount = 0, bidCount = 0, error = "Requests unavailable"))
        assertEquals(BidBoardPhase.Ready, bidBoardPhase(loading = false, requestCount = 1, bidCount = 0, error = "Try again"))
        assertNull(suggestedPriceLabel(null))
        assertEquals("Suggested price $9", suggestedPriceLabel("9.00"))
        assertEquals("Suggested price ZiG9", suggestedPriceLabel("9.00", "ZWG"))
        assertNull(requestDistanceLabel(null))
        assertEquals("Distance 800 m", requestDistanceLabel(800))
        assertEquals("Distance 12.4 km", requestDistanceLabel(12400))
        assertEquals("10.00", formatBidDollars(1000))
    }

    @Test
    fun homeAndMyOffersShareTheServerBid() {
        val listed = bidSubmissionAfterResult("2.99", null)
        val custom = bidSubmissionAfterResult("4.50", null)
        val interest = bidSubmissionAfterResult("2.99", null)
        val failed = bidSubmissionAfterResult("2.99", "This delivery is not open for bids")
        assertEquals("2.99", listed.amount)
        assertEquals("4.50", custom.amount)
        assertEquals("2.99", interest.amount)
        assertNull(failed.amount)
        assertEquals("This delivery is not open for bids", failed.error)
        assertTrue(requestStillNeedsOffer("delivery-1", emptyList(), emptyMap()))
        assertFalse(canStartBidSubmit(submittingBid = true, accepting = false))
        assertTrue(canStartBidSubmit(submittingBid = false, accepting = false))

        val server = listOf(ownBid("bid-1", "OPEN").copy(amount = "2.99"))
        assertEquals("2.99", resolvedSubmittedAmount(server, "delivery-1", optimistic = null))
        assertEquals("4.50", resolvedSubmittedAmount(emptyList(), "delivery-1", "4.50"))
        assertEquals(emptyMap<String, String>(), optimisticAmountsAfterServerRefresh(mapOf("delivery-1" to "2.99"), server))
        assertFalse(requestStillNeedsOffer("delivery-1", server))
        assertTrue(homeAndMyOffersMatch(server.first(), server.first()))
        assertFalse(viewDetailsOpensActiveDeliveries("OPEN"))
        assertFalse(viewDetailsOpensActiveDeliveries(null))
        assertFalse(viewDetailsOpensActiveDeliveries("ACCEPTED"))
        assertFalse(opensAcceptedDelivery("ACCEPTED"))
        assertFalse(opensAcceptedDelivery("OPEN"))
        assertEquals("Accepted", offerListStatus("ACCEPTED"))
        assertEquals("Not selected", offerListStatus("SUPERSEDED"))
        assertEquals("Waiting", offerListStatus("OPEN"))
        assertEquals("Urgent", offerServiceLabel("EXPRESS"))
        assertEquals("Flexible", offerServiceLabel("FLEXIBLE"))
        assertTrue(opensDeliveriesAfterListedOffer(null))
        assertFalse(opensDeliveriesAfterListedOffer("FLEXIBLE"))
        assertFalse(opensDeliveriesAfterListedOffer("EXPRESS"))

        val request = OpenBidRequest(
            id = "delivery-9",
            serviceClass = "FLEXIBLE",
            deliverBy = "2026-10-29T08:00:00Z",
            searchStartedAt = "2026-10-28T11:00:00Z",
            searchExpiresAt = "2026-10-28T11:05:00Z",
            offerResponseExpiresAt = "2026-10-28T12:00:00Z",
            suggestedPrice = "3.00",
            pickupAddress = "Pickup",
            dropoffAddress = "Drop-off",
            parcelDescription = "Parcel",
            parcelSize = "Small",
            distanceMeters = 800,
            currency = "USD",
        )
        val shown = availableRequests(emptyList(), listOf(request))
        assertEquals("delivery-9", shown.single().deliveryId)
        assertEquals("request:delivery-9", shown.single().assignmentId)
        assertEquals("2026-10-28T12:00:00Z", shown.single().expiresAt)
        assertEquals("2026-10-28T11:05:00Z", shown.single().searchExpiresAt)
        assertFalse(shown.single().expiresAt == request.deliverBy)
        assertFalse(shown.single().searchExpiresAt == request.deliverBy)
        val searching = availableRequests(
            emptyList(),
            listOf(request.copy(offerResponseExpiresAt = null)),
        ).single()
        assertEquals("2026-10-28T11:05:00Z", searching.expiresAt)
        assertEquals("2026-10-28T11:05:00Z", searching.searchExpiresAt)
        assertFalse(searching.expiresAt == request.deliverBy)
        assertEquals("3.00", shown.single().offeredPrice)
        val customerPriced = availableRequests(emptyList(), listOf(request.copy(offeredPrice = "4.50"))).single()
        assertEquals("4.50", customerPriced.offeredPrice)
        assertEquals("USD", shown.single().currency)
        assertEquals("", shown.single().paymentMethod)
        assertEquals("ECOCASH", availableRequests(emptyList(), listOf(request.copy(paymentMethod = "ECOCASH"))).single().paymentMethod)

        val legacy = sampleOffer(assignmentId = "assignment-1", deliveryId = "legacy-1", expiresAt = "2026-10-27T12:05:00Z", serviceClass = null)
        val classed = sampleOffer(assignmentId = "assignment-2", deliveryId = "classed-1", expiresAt = "2026-10-27T12:05:00Z", serviceClass = "FLEXIBLE")
        val merged = availableRequests(listOf(legacy, classed), listOf(request, request.copy(id = "legacy-1")))
        assertEquals(listOf("delivery-9", "legacy-1"), merged.map { it.deliveryId })
        assertTrue(merged.all { it.assignmentId.startsWith("request:") })
        assertTrue(merged.none { it.assignmentId == "assignment-1" || it.assignmentId == "assignment-2" })
        val openEnded = availableRequests(
            emptyList(),
            listOf(request.copy(deliverBy = null, searchStartedAt = null, searchExpiresAt = null, offerResponseExpiresAt = null)),
        ).single()
        assertEquals("delivery-9", openEnded.deliveryId)
        assertEquals("", openEnded.expiresAt)
        assertEquals("3.00", openEnded.offeredPrice)
        assertTrue(canAcceptOffer(openEnded.expiresAt, System.currentTimeMillis(), accepting = false, unavailable = false))

        assertFalse(marketplaceBidButtonsVisible("FLEXIBLE", ownBidsKnown = false, failure = null))
        assertFalse(marketplaceBidButtonsVisible("EXPRESS", ownBidsKnown = true, failure = MARKETPLACE_DISABLED))
        assertFalse(marketplaceBidButtonsVisible("FLEXIBLE", ownBidsKnown = true, failure = "This delivery is not open for bids"))
        assertTrue(marketplaceBidButtonsVisible("FLEXIBLE", ownBidsKnown = true, failure = "Network request failed. Check your connection and try again."))
        assertTrue(marketplaceBidButtonsVisible(null, ownBidsKnown = false, failure = MARKETPLACE_DISABLED))
        assertEquals(OFFERS_NOT_AVAILABLE, bidListProblemMessage(ApiError.Unexpected(MARKETPLACE_DISABLED)))
        assertEquals(BID_LIST_UNAVAILABLE, bidListProblemMessage(ApiError.Network))
        assertEquals(REQUEST_NO_LONGER_OPEN, displayedBidProblem(true, null, "The bidding window has closed"))
        assertEquals(MARKETPLACE_DISABLED, displayedBidProblem(true, MARKETPLACE_DISABLED, null))
        assertEquals(null, displayedBidProblem(false, MARKETPLACE_DISABLED, null))
        assertEquals("2.99", resolvedSubmittedAmount(server, "delivery-1", optimistic = null))
    }

    @Test
    fun newAndPendingFollowOpenBidsWithoutTreatingThemAsAssignments() {
        val openRequest = sampleOffer("request:delivery-1", "delivery-1", "2026-10-28T12:00:00Z", "FLEXIBLE")
        val otherRequest = sampleOffer("request:delivery-2", "delivery-2", "2026-10-28T13:00:00Z", "EXPRESS")
        val listedPrice = ownBid("bid-listed", "OPEN").copy(deliveryId = "delivery-1", amount = "2.99")
        val counteroffer = ownBid("bid-counter", "OPEN").copy(deliveryId = "delivery-3", amount = "8.00")
        val accepted = ownBid("bid-accepted", "ACCEPTED").copy(deliveryId = "delivery-4")
        val superseded = ownBid("bid-lost", "SUPERSEDED").copy(deliveryId = "delivery-5")
        val expired = ownBid("bid-old", "EXPIRED").copy(deliveryId = "delivery-6")
        val bids = listOf(listedPrice, counteroffer, accepted, superseded, expired)

        assertEquals(listOf("delivery-1", "delivery-2"), newMarketplaceOffers(listOf(openRequest, otherRequest), emptyList()).map { it.deliveryId })
        assertEquals(listOf("delivery-2"), newMarketplaceOffers(listOf(openRequest, otherRequest), bids).map { it.deliveryId })
        assertEquals(listOf("delivery-2"), newMarketplaceOffers(listOf(openRequest, otherRequest), emptyList(), mapOf("delivery-1" to "2.99")).map { it.deliveryId })

        val pending = pendingBids(bids)
        assertEquals(listOf("bid-listed", "bid-counter"), pending.map { it.bidId })
        assertEquals(listOf("2.99", "8.00"), pending.map { it.amount })
        assertTrue(pending.all { it.status == "OPEN" })
        assertEquals(AWAITING_CUSTOMER_RESPONSE, "Awaiting customer response")
        assertTrue(pending.none { it.status == "ACCEPTED" || it.status == "SUPERSEDED" || it.status == "EXPIRED" })

        val assigned = CommittedParcel(
            deliveryId = "delivery-4",
            assignmentId = "assignment-4",
            status = "RIDER_ASSIGNED",
            parcelDescription = "Parcel",
            serviceClass = "FLEXIBLE",
        )
        val second = assigned.copy(deliveryId = "delivery-7", assignmentId = "assignment-7", status = "COLLECTED")
        val finished = assigned.copy(deliveryId = "delivery-8", assignmentId = "assignment-8", status = "DELIVERED")
        val active = committedAssignmentsForDisplay(listOf(assigned, second, finished), "AVAILABLE", true)
        assertEquals(listOf("delivery-4", "delivery-7"), active.map { it.deliveryId })
        assertTrue(active.none { pending.any { bid -> bid.deliveryId == it.deliveryId && bid.status == "OPEN" } })
        assertEquals(listOf("delivery-8"), completedDeliveries(listOf(assigned, second, finished)).map { it.deliveryId })
    }

    @Test
    fun aNotificationOpensTheListedBidRequestAndSkipsClosedOnes() {
        val open = OpenBidRequest(
            id = "delivery-9",
            serviceClass = "FLEXIBLE",
            deliverBy = "2099-01-01T00:00:00Z",
            suggestedPrice = "3.00",
            pickupAddress = "Pickup",
            dropoffAddress = "Drop-off",
            parcelDescription = "Parcel",
            parcelSize = "Small",
        )
        val listed = availableRequests(emptyList(), listOf(open))
        val now = 1_700_000_000_000L
        val byRequestId = notificationBidRequest(listed, "request:delivery-9")
        val byDeliveryId = notificationBidRequest(listed, "delivery-9")
        assertEquals("delivery-9", byRequestId?.deliveryId)
        assertEquals(byRequestId?.assignmentId, byDeliveryId?.assignmentId)
        assertTrue(notificationRequestCanOpen(byRequestId != null, byRequestId?.expiresAt, now))
        assertNull(notificationBidRequest(listed, "assignment-1"))
        assertNull(notificationBidRequest(emptyList(), "delivery-9"))
        assertFalse(notificationRequestCanOpen(listed = false, expiresAt = "2099-01-01T00:00:00Z", nowMillis = now))
        assertFalse(notificationRequestCanOpen(listed = true, expiresAt = "2020-01-01T00:00:00.000Z", nowMillis = now))
        assertTrue(notificationRequestCanOpen(listed = true, expiresAt = "", nowMillis = now))

        val alreadyBid = ownBid("bid-1", "OPEN").copy(deliveryId = "delivery-9")
        assertEquals(1, homeNewRequestCount(listOf(open), emptyList()))
        assertEquals(0, homeNewRequestCount(listOf(open), listOf(alreadyBid)))
        assertEquals(0, homeNewRequestCount(emptyList(), emptyList()))
    }
}

private fun sampleOffer(assignmentId: String, deliveryId: String, expiresAt: String, serviceClass: String?): OfferResponse {
    return OfferResponse(
        assignmentId = assignmentId,
        deliveryId = deliveryId,
        expiresAt = expiresAt,
        offeredPrice = "2.99",
        currency = "USD",
        payer = "SENDER",
        paymentMethod = "CASH",
        parcel = ParcelResponse("Parcel", "Small"),
        pickup = StopResponse("Pickup", contactName = "", contactPhone = ""),
        dropoff = StopResponse("Drop-off", contactName = "", contactPhone = ""),
        serviceClass = serviceClass,
    )
}

private fun ownBid(id: String, status: String) = OwnBid(
    bidId = id,
    deliveryId = "delivery-1",
    amount = "10.00",
    currency = "USD",
    status = status,
    createdAt = "2026-10-24T08:00:00.000Z",
    serviceClass = "FLEXIBLE",
    pickupAddress = "Pickup",
    dropoffAddress = "Dropoff",
    deliverBy = "2026-10-24T18:00:00.000Z",
)

private fun parcel(deliveryId: String, serviceClass: String) = CommittedParcel(
    deliveryId = deliveryId,
    assignmentId = "assignment-$deliveryId",
    status = "RIDER_ASSIGNED",
    serviceClass = serviceClass,
)

private fun MockWebServer.service(): RiderService {
    return retrofit(url("/").toString(), httpClient()).create(RiderService::class.java)
}

private fun json(body: String): MockResponse {
    return MockResponse().setResponseCode(200).setHeader("Content-Type", "application/json").setBody(body)
}
