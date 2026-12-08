package com.riders.rider

import com.riders.rider.core.network.ApiJson
import com.riders.rider.core.network.BidRequestBody
import com.riders.rider.core.network.MANUAL_PRICE_CAPABILITY
import com.riders.rider.core.network.OfferResponse
import com.riders.rider.core.network.authenticatedRiderRequest
import com.riders.rider.feature.bids.domain.OpenBidRequest
import com.riders.rider.feature.bids.domain.bidRequestOffer
import com.riders.rider.feature.delivery.domain.DeliveryContacts
import com.riders.rider.feature.delivery.domain.navigationTarget
import com.riders.rider.feature.offers.domain.deliveryDistanceLabel
import kotlinx.serialization.serializer
import okhttp3.Request
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ManualPriceRiderTest {
    @Test
    fun aManualRequestKeepsTheTypedStopsAndCustomerOffer() {
        val parsed = ApiJson.decodeFromString(
            serializer<BidRequestBody>(),
            """
            {"id":"delivery-1","offeredPrice":"4.50","suggestedPrice":null,"distanceMeters":null,"pricingVersion":null,"pickupAddress":"House 12, Mufakose","dropoffAddress":"4 Jason Moyo Avenue","pickupLandmark":"Opposite the shop","dropoffLandmark":"Blue gate","paymentMethod":"CASH","serviceClass":"EXPRESS","currency":"USD"}
            """.trimIndent(),
        )
        assertNull(parsed.distanceMeters)
        assertNull(parsed.suggestedPrice)
        assertNull(parsed.pricingVersion)
        val offer = bidRequestOffer(request(parsed))
        assertEquals("4.50", offer?.offeredPrice)
        assertNull(offer?.distanceMeters)
        assertNull(offer?.pricingVersion)
        assertEquals("Opposite the shop", offer?.pickup?.landmark)
        assertEquals("Blue gate", offer?.dropoff?.landmark)
        assertEquals("CASH", offer?.paymentMethod)
        assertEquals("EXPRESS", offer?.serviceClass)
        val unresolved = bidRequestOffer(
            request(parsed).copy(id = "delivery-2", offeredPrice = null, suggestedPrice = null, distanceMeters = null),
        )
        assertEquals("", unresolved?.offeredPrice)
        val stored = ApiJson.decodeFromString(
            serializer<OfferResponse>(),
            """
            {"assignmentId":"assignment-1","deliveryId":"delivery-1","expiresAt":"","offeredPrice":"12.00","currency":"USD","payer":"","paymentMethod":"CASH","serviceClass":"EXPRESS","parcel":{"description":"Documents","size":"SMALL"},"pickup":{"address":"House 12, Mufakose","landmark":"Opposite the shop","contactName":"Rudo","contactPhone":""},"dropoff":{"address":"4 Jason Moyo Avenue","latitude":"-17.7800000","longitude":"31.0500000","landmark":"Blue gate","contactName":"Tendai","contactPhone":""},"distanceMeters":null,"pricingVersion":null}
            """.trimIndent(),
        )
        assertNull(stored.distanceMeters)
        assertNull(stored.pricingVersion)
        assertNull(stored.pickup.latitude)
        assertEquals("-17.7800000", stored.dropoff.latitude)
        assertEquals("12.00", stored.offeredPrice)
    }

    @Test
    fun distanceDisplayPrefersExactValuesAndLabelsEstimatesAndMissingDistances() {
        assertEquals("2.0 km", deliveryDistanceLabel(2_000, null))
        assertEquals("2.0 km", deliveryDistanceLabel(2_000, 3_000))
        assertEquals("~2.0 km", deliveryDistanceLabel(null, 2_000))
        assertEquals("~2.0 km", deliveryDistanceLabel(-1, 2_000))
        assertEquals("Unknown", deliveryDistanceLabel(null, null))
        assertEquals("Unknown", deliveryDistanceLabel(null, -1))
        assertEquals("0 m", deliveryDistanceLabel(0, null))
        assertEquals("1.5 km", deliveryDistanceLabel(1_500, null))
    }

    @Test
    fun navigationFollowsOnlyTheStopThatHasCoordinates() {
        val contacts = DeliveryContacts(
            pickupName = "Rudo",
            pickupPhone = "+263771111111",
            dropoffName = "Tendai",
            dropoffPhone = "+263772222222",
            dropoffLatitude = "-17.80",
            dropoffLongitude = "31.04",
        )
        assertNull(navigationTarget("COLLECTING", contacts, "House 12, Mufakose", "Opposite the shop", "4 Jason Moyo Avenue", "Blue gate"))
        val dropoff = navigationTarget("COLLECTED", contacts, "House 12, Mufakose", "Opposite the shop", "4 Jason Moyo Avenue", "Blue gate")
        assertEquals("geo:-17.80,31.04?q=-17.80,31.04", dropoff?.uri)
    }

    @Test
    fun authenticatedRiderRequestsAdvertiseManualPriceSupport() {
        val request = authenticatedRiderRequest(
            Request.Builder().url("https://riders.example/riders/me/bids").build(),
            "access-token",
        )
        assertEquals("Bearer access-token", request.header("Authorization"))
        assertEquals(MANUAL_PRICE_CAPABILITY, request.header("X-Riders-Capabilities"))
    }

    private fun request(parsed: BidRequestBody) = OpenBidRequest(
        id = parsed.id,
        serviceClass = parsed.serviceClass,
        deliverBy = null,
        suggestedPrice = parsed.suggestedPrice,
        offeredPrice = parsed.offeredPrice,
        pickupAddress = parsed.pickupAddress,
        dropoffAddress = parsed.dropoffAddress,
        pickupLandmark = parsed.pickupLandmark,
        dropoffLandmark = parsed.dropoffLandmark,
        parcelDescription = "Documents",
        parcelSize = "SMALL",
        distanceMeters = parsed.distanceMeters,
        pricingVersion = parsed.pricingVersion,
        currency = parsed.currency,
        paymentMethod = parsed.paymentMethod,
    )
}
