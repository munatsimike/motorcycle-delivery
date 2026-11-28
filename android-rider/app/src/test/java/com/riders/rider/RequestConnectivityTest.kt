package com.riders.rider

import com.riders.rider.core.design.AUTHENTICATED_REACHABILITY_MS
import com.riders.rider.core.design.NETWORK_NOTICE_HOLD_MS
import com.riders.rider.core.design.NetworkAvailability
import com.riders.rider.core.design.NetworkLink
import com.riders.rider.core.design.NetworkLinkSnapshot
import com.riders.rider.core.design.NetworkTransport
import com.riders.rider.core.design.classifyNetwork
import com.riders.rider.core.design.networkTransport
import com.riders.rider.core.design.onNetworkDown
import com.riders.rider.core.design.onNetworkUp
import com.riders.rider.core.design.requestConnectivityAllowsAction
import com.riders.rider.core.design.requestMapActionsEnabled
import com.riders.rider.core.design.settleNetworkLink
import com.riders.rider.core.design.showNetworkUnavailableWarning
import com.riders.rider.core.network.recordsAuthenticatedReachability
import com.riders.rider.feature.offers.domain.requestCountdownExpired
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.Response
import java.time.Instant

class RequestConnectivityTest {
    private val connected = NetworkLinkSnapshot(NetworkLink.Connected, null)

    @Test
    fun unvalidatedNetworkWithARecentAuthenticatedResponseKeepsRequestActions() {
        assertEquals(NetworkTransport.Unvalidated, networkTransport(hasInternet = true, validated = false))
        assertEquals(NetworkTransport.Validated, networkTransport(hasInternet = true, validated = true))
        assertEquals(NetworkTransport.Unavailable, networkTransport(hasInternet = false, validated = false))
        val proof = 10_000L
        assertTrue(requestConnectivityAllowsAction(NetworkLink.Connected, NetworkTransport.Unvalidated, proof, proof + 1_000L))
        assertTrue(requestConnectivityAllowsAction(NetworkLink.Connected, NetworkTransport.Validated, null, proof))
        assertFalse(requestConnectivityAllowsAction(NetworkLink.Connected, NetworkTransport.Unvalidated, null, proof))
        assertFalse(requestConnectivityAllowsAction(
            NetworkLink.Connected,
            NetworkTransport.Unvalidated,
            proof,
            proof + AUTHENTICATED_REACHABILITY_MS + 1,
        ))
        assertTrue(recordsAuthenticatedReachability(establishedSession = true, value = Response.success("ok")))
        assertFalse(recordsAuthenticatedReachability(establishedSession = false, value = Response.success("ok")))
        assertFalse(recordsAuthenticatedReachability(
            establishedSession = true,
            value = Response.error<String>(401, "{}".toResponseBody("application/json".toMediaType())),
        ))
        assertTrue(recordsAuthenticatedReachability(establishedSession = true, value = "decoded-body"))
        assertFalse(showNetworkUnavailableWarning(
            classifyNetwork(NetworkLink.Connected, transportFailure = true, backendFailure = false, transportSinceMillis = 0L, nowMillis = 1_000L),
            transportFailure = true,
        ))
    }

    @Test
    fun confirmedConnectivityLossDisablesRequestActionsAndKeepsTheWarning() {
        val started = onNetworkDown(connected, nowMillis = 1_000L)
        val lost = settleNetworkLink(started, nowMillis = 1_000L + NETWORK_NOTICE_HOLD_MS)
        assertEquals(NetworkLink.Disconnected, lost.link)
        assertFalse(requestConnectivityAllowsAction(lost.link, NetworkTransport.Unavailable, 1_000L, 1_000L + NETWORK_NOTICE_HOLD_MS))
        assertFalse(requestMapActionsEnabled(
            reachable = false,
            bidsOpen = true,
            countdownExpired = false,
            accepting = false,
            submitting = false,
            declining = false,
        ))
        val availability = classifyNetwork(
            NetworkLink.Disconnected,
            transportFailure = true,
            backendFailure = false,
            transportSinceMillis = 1_000L,
            nowMillis = 1_000L + NETWORK_NOTICE_HOLD_MS,
        )
        assertEquals(NetworkAvailability.Disconnected, availability)
        assertTrue(showNetworkUnavailableWarning(availability, transportFailure = true))
    }

    @Test
    fun wifiToMobileHandoverKeepsActionsUntilConnectivityIsActuallyLost() {
        val dropped = onNetworkDown(connected, nowMillis = 5_000L)
        val duringHold = settleNetworkLink(dropped, nowMillis = 5_000L + NETWORK_NOTICE_HOLD_MS - 1)
        assertEquals(NetworkLink.Connected, duringHold.link)
        assertTrue(requestConnectivityAllowsAction(duringHold.link, NetworkTransport.Unavailable, 4_000L, 6_000L))
        val mobile = onNetworkUp(duringHold)
        assertEquals(NetworkLink.Connected, mobile.link)
        assertNull(mobile.downSinceMillis)
        assertTrue(requestConnectivityAllowsAction(mobile.link, NetworkTransport.Unvalidated, 4_000L, 6_500L))
        assertTrue(requestConnectivityAllowsAction(mobile.link, NetworkTransport.Validated, null, 6_500L))
        val settledLoss = settleNetworkLink(dropped, nowMillis = 5_000L + NETWORK_NOTICE_HOLD_MS)
        assertEquals(NetworkLink.Disconnected, settledLoss.link)
        assertFalse(requestConnectivityAllowsAction(settledLoss.link, NetworkTransport.Unavailable, 4_000L, 8_000L))
        val arrived = onNetworkUp(settledLoss)
        assertEquals(NetworkLink.Connected, arrived.link)
        assertTrue(requestConnectivityAllowsAction(arrived.link, NetworkTransport.Unvalidated, 4_000L, 8_000L))
    }

    @Test
    fun recoveryWhileARequestMapIsOpenEnablesActionsAgain() {
        val lost = settleNetworkLink(onNetworkDown(connected, nowMillis = 2_000L), nowMillis = 2_000L + NETWORK_NOTICE_HOLD_MS)
        assertFalse(requestMapActionsEnabled(reachable = false, bidsOpen = true, countdownExpired = false, accepting = false, submitting = false, declining = false))
        val restored = onNetworkUp(lost)
        assertEquals(NetworkLink.Connected, restored.link)
        val validated = requestConnectivityAllowsAction(restored.link, NetworkTransport.Validated, null, 9_000L)
        assertTrue(requestMapActionsEnabled(validated, bidsOpen = true, countdownExpired = false, accepting = false, submitting = false, declining = false))
        val waitingForProof = requestConnectivityAllowsAction(restored.link, NetworkTransport.Unvalidated, null, 9_000L)
        assertFalse(requestMapActionsEnabled(waitingForProof, bidsOpen = true, countdownExpired = false, accepting = false, submitting = false, declining = false))
        val proved = requestConnectivityAllowsAction(restored.link, NetworkTransport.Unvalidated, 9_000L, 9_000L)
        assertTrue(requestMapActionsEnabled(proved, bidsOpen = true, countdownExpired = false, accepting = false, submitting = false, declining = false))
        assertFalse(requestMapActionsEnabled(proved, bidsOpen = false, countdownExpired = false, accepting = false, submitting = false, declining = false))
        assertFalse(requestMapActionsEnabled(proved, bidsOpen = true, countdownExpired = false, accepting = true, submitting = false, declining = false))
    }

    @Test
    fun requestExpiryWhileDisconnectedStillDisablesTheActions() {
        val opened = Instant.parse("2026-11-28T14:30:48Z")
        val search = opened.plusSeconds(6 * 60).toString()
        val expires = opened.plusSeconds(6 * 60 + 5).toString()
        val whileTimeRemains = opened.plusSeconds(33).toEpochMilli()
        assertFalse(requestCountdownExpired(search, expires, whileTimeRemains))
        assertFalse(requestMapActionsEnabled(
            reachable = false,
            bidsOpen = true,
            countdownExpired = requestCountdownExpired(search, expires, whileTimeRemains),
            accepting = false,
            submitting = false,
            declining = false,
        ))
        val afterDeadline = opened.plusSeconds(6 * 60 + 1).toEpochMilli()
        assertTrue(requestCountdownExpired(search, expires, afterDeadline))
        assertFalse(requestMapActionsEnabled(
            reachable = false,
            bidsOpen = true,
            countdownExpired = true,
            accepting = false,
            submitting = false,
            declining = false,
        ))
        assertFalse(requestMapActionsEnabled(
            reachable = true,
            bidsOpen = true,
            countdownExpired = true,
            accepting = false,
            submitting = false,
            declining = false,
        ))
    }
}
