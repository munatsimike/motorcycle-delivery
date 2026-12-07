package com.riders.rider

import com.riders.rider.core.network.ApiError
import com.riders.rider.core.network.ApiJson
import com.riders.rider.core.network.BidRequestBody
import com.riders.rider.feature.availability.domain.LOCATION_MAX_FIX_AGE_MS
import com.riders.rider.feature.bids.domain.REQUEST_NO_LONGER_AVAILABLE
import com.riders.rider.feature.bids.domain.availableRequests
import com.riders.rider.feature.bids.domain.bidRejectionForRider
import com.riders.rider.feature.delivery.domain.GeoPoint
import com.riders.rider.feature.offers.domain.OPEN_REQUEST_LIST_MS
import com.riders.rider.feature.offers.domain.openRequestListExpired
import com.riders.rider.feature.offers.domain.requestPickupEtaLabel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DispatchCompatibilityTest {
    private val pickup = GeoPoint(-17.8292, 31.0522)

    @Test
    fun pickupEtaUsesTheSnapshotRadiusAndOmitsAnUnusableFix() {
        assertNull(requestPickupEtaLabel(null, pickup, 0L, 10_000))
        assertNull(requestPickupEtaLabel(north(400), null, 0L, 10_000))
        assertNull(requestPickupEtaLabel(north(400), pickup, LOCATION_MAX_FIX_AGE_MS + 1, 10_000))
        assertNull(requestPickupEtaLabel(pickup, pickup, 0L, 10_000))
        assertNotNull(requestPickupEtaLabel(north(400), pickup, LOCATION_MAX_FIX_AGE_MS, 1_000))
        for (kilometres in listOf(1, 2, 4, 5, 10, 30)) {
            val radius = kilometres * 1_000
            assertNotNull(requestPickupEtaLabel(north(400), pickup, 0L, radius))
            assertNull(requestPickupEtaLabel(north(radius + 800), pickup, 0L, radius))
            assertNotNull(requestPickupEtaLabel(north(radius + 800), pickup, 0L, null))
        }
        assertNotNull(requestPickupEtaLabel(GeoPoint(52.3676, 4.9041), pickup, 0L, null))
        assertNull(requestPickupEtaLabel(GeoPoint(52.3676, 4.9041), pickup, 0L, 30_000))
    }

    @Test
    fun openRequestsStayListedWhenTheBackendAuthorisesThem() {
        val request = com.riders.rider.feature.bids.domain.OpenBidRequest(
            id = "delivery-far",
            serviceClass = "FLEXIBLE",
            deliverBy = null,
            suggestedPrice = "9.00",
            pickupAddress = "Harare",
            dropoffAddress = "Harare",
            pickupLatitude = "52.3676",
            pickupLongitude = "4.9041",
            parcelDescription = "Documents",
            parcelSize = "SMALL",
            dispatchRadiusMetres = 2_000,
        )
        val listed = availableRequests(emptyList(), listOf(request))
        assertEquals(1, listed.size)
        assertEquals(2_000, listed.single().dispatchRadiusMetres)
    }

    @Test
    fun anOlderOpenRequestPayloadWithoutARadiusStillDecodes() {
        val legacy = """{"id":"delivery-1","serviceClass":"FLEXIBLE","pickupAddress":"A","dropoffAddress":"B","parcelDescription":"Box","parcelSize":"SMALL"}"""
        val decoded = ApiJson.decodeFromString(BidRequestBody.serializer(), legacy)
        assertNull(decoded.dispatchRadiusMetres)
        val current = ApiJson.decodeFromString(
            BidRequestBody.serializer(),
            legacy.dropLast(1) + ""","dispatchRadiusMetres":4000}""",
        )
        assertEquals(4_000, current.dispatchRadiusMetres)
    }

    @Test
    fun eligibilityRejectionRefreshesAndNetworkFailureDoesNot() {
        val outside = bidRejectionForRider(ApiError.Conflict("This request is no longer available"))
        assertEquals(REQUEST_NO_LONGER_AVAILABLE, outside.message)
        assertTrue(outside.refreshRequests)
        val network = bidRejectionForRider(ApiError.Network)
        assertFalse(network.refreshRequests)
        assertFalse(network.message.contains("no longer available"))
        val technical = bidRejectionForRider(ApiError.Conflict("java.lang.IllegalStateException: radius"))
        assertFalse(technical.refreshRequests)
        assertFalse(technical.message.contains("Exception"))
        val server = bidRejectionForRider(ApiError.Unexpected("Internal server error"))
        assertFalse(server.refreshRequests)
        assertFalse(server.message.contains("Internal server error"))
    }

    @Test
    fun aConfirmedRequestListDoesNotStayActionablePastOneSearchWindow() {
        assertFalse(openRequestListExpired(null, OPEN_REQUEST_LIST_MS))
        assertFalse(openRequestListExpired(1_000L, 1_000L + OPEN_REQUEST_LIST_MS))
        assertTrue(openRequestListExpired(1_000L, 1_000L + OPEN_REQUEST_LIST_MS + 1))
    }

    private fun north(metres: Int): GeoPoint {
        return GeoPoint(pickup.latitude + metres / 111_320.0, pickup.longitude)
    }
}
