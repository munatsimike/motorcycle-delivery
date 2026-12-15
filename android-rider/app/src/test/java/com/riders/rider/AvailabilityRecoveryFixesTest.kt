package com.riders.rider

import com.riders.rider.core.network.ApiError
import com.riders.rider.core.network.ApiResult
import com.riders.rider.core.network.RiderService
import com.riders.rider.core.network.SessionRequest
import com.riders.rider.core.network.apiCall
import com.riders.rider.core.network.boundSessionRequest
import com.riders.rider.core.network.httpClient
import com.riders.rider.core.network.retrofit
import com.riders.rider.core.network.sessionBoundCalls
import com.riders.rider.core.session.AuthSession
import com.riders.rider.core.session.MemorySessionStore
import com.riders.rider.feature.availability.data.AvailabilityUpdate
import com.riders.rider.feature.availability.data.OFFLINE_ATTEMPTS
import com.riders.rider.feature.availability.data.confirmOffline
import com.riders.rider.feature.home.OfflineStep
import com.riders.rider.feature.home.nextOfflineStep
import kotlinx.coroutines.test.runTest
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AvailabilityRecoveryFixesTest {
    @Test
    fun aBusyDashboardWaitsAndThenSendsTheOfflineCommand() {
        assertEquals(OfflineStep.Wait, nextOfflineStep(sessionCurrent = true, offlineWanted = true, dashboardBusy = true, changingAvailability = false))
        assertEquals(OfflineStep.Wait, nextOfflineStep(true, true, dashboardBusy = false, changingAvailability = true))
        assertEquals(OfflineStep.Send, nextOfflineStep(true, true, dashboardBusy = false, changingAvailability = false))
        assertEquals(OfflineStep.Abandon, nextOfflineStep(sessionCurrent = false, offlineWanted = true, dashboardBusy = false, changingAvailability = false))
        assertEquals(OfflineStep.Abandon, nextOfflineStep(true, offlineWanted = false, dashboardBusy = false, changingAvailability = false))
    }

    @Test
    fun failedOfflineRetriesThenReportsTheErrorWithoutClaimingSuccess() = runTest {
        var sends = 0
        val result = confirmOffline(
            owner = "rider",
            sessionCurrent = { true },
            stillWanted = { true },
            send = {
                sends += 1
                if (sends < OFFLINE_ATTEMPTS) ApiResult.Err(ApiError.Network) else ApiResult.Err(ApiError.Network)
            },
            pause = {},
        )
        assertEquals(OFFLINE_ATTEMPTS, sends)
        assertTrue(result is ApiResult.Err)
    }

    @Test
    fun offlineSucceedsOnALaterAttemptAndStopsWhenTheAccountChanges() = runTest {
        var sends = 0
        val recovered = confirmOffline(
            owner = "rider",
            sessionCurrent = { true },
            stillWanted = { true },
            send = {
                sends += 1
                if (sends == 1) ApiResult.Err(ApiError.Network) else ApiResult.Ok(AvailabilityUpdate("OFFLINE", null))
            },
            pause = {},
        )
        assertTrue(recovered is ApiResult.Ok)
        assertEquals(2, sends)
        var current = true
        val abandoned = confirmOffline(
            owner = "rider",
            sessionCurrent = { current },
            stillWanted = { true },
            send = {
                current = false
                ApiResult.Ok(AvailabilityUpdate("OFFLINE", null))
            },
            pause = {},
        )
        assertNull(abandoned)
    }

    @Test
    fun anOldRecoveryTagIsNotRewrittenToTheNewAccount() {
        val store = MemorySessionStore(AuthSession("new-access", "new-refresh", "soon", "later"))
        val request = Request.Builder()
            .url("https://example.test/riders/me/availability/online")
            .tag(SessionRequest::class.java, SessionRequest("previous-rider"))
            .build()
        val bound = boundSessionRequest(request, store)
        assertEquals("previous-rider", bound.tag(SessionRequest::class.java)?.identity)
    }

    @Test
    fun switchingAccountsBeforeTheCallDoesNotSendTheOnlineRequest() = runTest {
        val server = MockWebServer()
        server.start()
        try {
            val store = MemorySessionStore(AuthSession("old-access", "old-refresh", "soon", "later"))
            val previous = store.identity.value
            val riders = riders(server, store)
            store.write(AuthSession("new-access", "new-refresh", "soon", "later"))
            val result = apiCall { riders.online(SessionRequest(previous)) }
            assertTrue(result is ApiResult.Err && result.error is ApiError.SessionEnded)
            assertEquals(0, server.requestCount)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun theSameAccountStillSendsItsOwnToken() = runTest {
        val server = MockWebServer()
        server.start()
        try {
            val store = MemorySessionStore(AuthSession("rider-access", "rider-refresh", "soon", "later"))
            val riders = riders(server, store)
            server.enqueue(MockResponse().setResponseCode(200).setHeader("Content-Type", "application/json").setBody("""{"availability":"AVAILABLE"}"""))
            val result = apiCall { riders.online(SessionRequest(store.identity.value)) }
            assertTrue(result is ApiResult.Ok)
            assertEquals("Bearer rider-access", server.takeRequest().getHeader("Authorization"))
        } finally {
            server.shutdown()
        }
    }

    private fun riders(server: MockWebServer, store: MemorySessionStore): RiderService {
        val client = httpClient {
            addInterceptor(com.riders.rider.core.network.SessionRequestInterceptor(store))
            addNetworkInterceptor(com.riders.rider.core.network.SessionNetworkInterceptor(store))
        }
        return retrofit(server.url("/").toString(), sessionBoundCalls(client, store)).create(RiderService::class.java)
    }
}
