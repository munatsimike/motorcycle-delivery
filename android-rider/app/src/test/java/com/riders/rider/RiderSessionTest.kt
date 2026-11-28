package com.riders.rider

import com.riders.rider.core.network.ApiError
import com.riders.rider.core.network.ApiResult
import com.riders.rider.core.network.AuthService
import com.riders.rider.core.network.RefreshAuthenticator
import com.riders.rider.core.network.RefreshRequest
import com.riders.rider.core.network.RiderService
import com.riders.rider.core.network.SessionResponse
import com.riders.rider.core.network.SessionStorageException
import com.riders.rider.core.network.apiCall
import com.riders.rider.core.network.httpClient
import com.riders.rider.core.network.performRefresh
import com.riders.rider.core.network.retrofit
import com.riders.rider.core.design.isConnectionFailure
import com.riders.rider.core.network.text
import com.riders.rider.core.session.AuthSession
import com.riders.rider.core.session.MemorySessionStore
import com.riders.rider.core.session.SessionStore
import com.riders.rider.feature.auth.data.AuthRepository
import com.riders.rider.feature.auth.domain.DeviceReplacementNotice
import com.riders.rider.feature.auth.data.LoginStart
import com.riders.rider.feature.auth.data.VerifyOutcome
import com.riders.rider.feature.offers.domain.AcceptKeys
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.test.runTest
import okhttp3.Interceptor
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class RiderSessionTest {
    @Test
    fun pendingLoginDoesNotSendACode() = runTest {
        val server = MockWebServer()
        server.enqueue(json("""{"status":"pending"}"""))
        server.start()
        try {
            val auth = server.auth()
            val result = AuthRepository(auth, MemorySessionStore()).requestLogin("+263771234567")
            assertEquals(ApiResult.Ok(LoginStart.CodeSent), result)
            val recorded = server.takeRequest()
            assertEquals("/auth/rider/login/whatsapp", recorded.path)
            assertNull(recorded.getHeader("Authorization"))
            val body = recorded.body.readUtf8()
            assertTrue(body.contains("+263771234567"))
            assertTrue(!body.contains("code"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun unavailableLoginDoesNotOpenVerificationOrSaveASession() = runTest {
        val server = MockWebServer()
        server.enqueue(json("""{"status":"unavailable","fullName":"Rudo","address":"1 First Street"}"""))
        server.start()
        try {
            val store = MemorySessionStore()
            val result = AuthRepository(server.auth(), store).requestLogin("+263771234567")
            assertTrue(result is ApiResult.Err)
            assertNull(store.read())
            val recorded = server.takeRequest()
            assertEquals("/auth/rider/login/whatsapp", recorded.path)
            assertFalse(recorded.body.readUtf8().contains("code"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun unknownLoginStatusIsNotTreatedAsACode() = runTest {
        val server = MockWebServer()
        server.enqueue(json("""{"status":"sign_in"}"""))
        server.start()
        try {
            val result = AuthRepository(server.auth(), MemorySessionStore()).requestLogin("+263771234567")
            assertTrue(result is ApiResult.Err)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun invalidOtpShowsTheServerMessageAndDoesNotSaveASession() = runTest {
        val server = MockWebServer()
        server.enqueue(json("""{"message":"Verification code is invalid","error":"Unauthorized","statusCode":401}""", 401))
        server.start()
        try {
            val store = MemorySessionStore()
            val result = AuthRepository(server.auth(), store).verify("login", "+263771234567", "000000")
            assertEquals("Verification code is invalid", (result as ApiResult.Err).error.text())
            assertNull(store.read())
            assertEquals("/auth/rider/login/whatsapp/verify", server.takeRequest().path)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun registrationSendsOnlyThePhoneBeforeVerification() = runTest {
        val server = MockWebServer()
        server.enqueue(json("""{"status":"pending"}"""))
        server.start()
        try {
            val result = AuthRepository(server.auth(), MemorySessionStore()).startWhatsAppRegistration("+263771234567")
            assertTrue(result is ApiResult.Ok)
            val recorded = server.takeRequest()
            assertEquals("/auth/rider/register/whatsapp", recorded.path)
            val body = recorded.body.readUtf8()
            assertTrue(body.contains("+263771234567"))
            assertFalse(body.contains("fullName"))
            assertFalse(body.contains("password"))
            assertFalse(body.contains("accountKind"))
            assertFalse(body.contains("register/complete"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun olderRegistrationVerificationSavesTheSession() = runTest {
        val server = MockWebServer()
        server.enqueue(session("access-1", "refresh-1"))
        server.start()
        try {
            val store = MemorySessionStore()
            val result = AuthRepository(server.auth(), store).verify("registration", "+263771234567", "123456")
            assertEquals(ApiResult.Ok(VerifyOutcome.SignedIn), result)
            assertEquals("access-1", store.read()?.accessToken)
            val recorded = server.takeRequest()
            assertEquals("/auth/rider/register/whatsapp/verify", recorded.path)
            assertEquals(1, server.requestCount)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun verifiedRegistrationSavesTheSession() = runTest {
        val server = MockWebServer()
        server.enqueue(session("access-verified", "refresh-verified"))
        server.start()
        try {
            val store = MemorySessionStore()
            val result = AuthRepository(server.auth(), store).verify("registration", "+263771234567", "123456")
            assertEquals(ApiResult.Ok(VerifyOutcome.SignedIn), result)
            assertEquals("access-verified", store.read()?.accessToken)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun existingAccountRegistrationSavesTheSession() = runTest {
        val server = MockWebServer()
        server.enqueue(session("access-existing", "refresh-existing"))
        server.start()
        try {
            val store = MemorySessionStore()
            val result = AuthRepository(server.auth(), store).verify("registration", "+263771234567", "123456")
            assertEquals(ApiResult.Ok(VerifyOutcome.SignedIn), result)
            assertEquals("access-existing", store.read()?.accessToken)
            assertEquals("refresh-existing", store.read()?.refreshToken)
            val recorded = server.takeRequest()
            assertEquals("/auth/rider/register/whatsapp/verify", recorded.path)
            assertEquals(1, server.requestCount)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun verifiedRegistrationDoesNotWaitForAnotherAccountForm() = runTest {
        val server = MockWebServer()
        server.enqueue(session("access-form", "refresh-form"))
        server.start()
        try {
            val store = MemorySessionStore()
            val result = AuthRepository(server.auth(), store).verify("registration", "+263771234567", "123456")
            assertEquals(ApiResult.Ok(VerifyOutcome.SignedIn), result)
            assertEquals("access-form", store.read()?.accessToken)
            assertEquals("/auth/rider/register/whatsapp/verify", server.takeRequest().path)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun completingRegistrationSavesTheSessionAsAnIndividual() = runTest {
        val server = MockWebServer()
        server.enqueue(session("access-1", "refresh-1"))
        server.start()
        try {
            val store = MemorySessionStore()
            val result = AuthRepository(server.auth(), store).completeRegistration(
                "proof-token",
                "Tendai Moyo",
                "12 Samora Machel Avenue",
            )
            assertEquals(ApiResult.Ok(VerifyOutcome.SignedIn), result)
            assertEquals("access-1", store.read()?.accessToken)
            val recorded = server.takeRequest()
            assertEquals("/auth/rider/register/whatsapp/complete", recorded.path)
            val body = recorded.body.readUtf8()
            assertTrue(body.contains("proof-token"))
            assertTrue(body.contains("Tendai Moyo"))
            assertTrue(body.contains("12 Samora Machel Avenue"))
            assertFalse(body.contains("accountKind"))
        } finally {
            server.shutdown()
        }
    }

    fun verifiedProofOpensRegistrationWithoutASession() = runTest {
        val server = MockWebServer()
        server.enqueue(json("""{"status":"verified","registrationToken":"proof-token","fullName":"Rudo Ncube","readOnly":["fullName"]}"""))
        server.start()
        try {
            val store = MemorySessionStore()
            val result = AuthRepository(server.auth(), store).verify("login", "+263771234567", "123456")
            val outcome = (result as ApiResult.Ok).value as VerifyOutcome.NeedsAccount
            assertEquals("proof-token", outcome.registrationToken)
            assertEquals("Rudo Ncube", outcome.fullName)
            assertTrue(outcome.lockDetails)
            assertNull(store.read())
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun rejectedRegistrationShowsTheServerMessage() = runTest {
        val server = MockWebServer()
        server.enqueue(json("""{"message":"Authentication failed","error":"Unauthorized","statusCode":401}""", 401))
        server.start()
        try {
            val store = MemorySessionStore()
            val result = AuthRepository(server.auth(), store).verify("registration", "+263771234567", "123456")
            assertEquals("Authentication failed", (result as ApiResult.Err).error.text())
            assertNull(store.read())
            assertEquals("/auth/rider/register/whatsapp/verify", server.takeRequest().path)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun verifyNetworkFailureDoesNotSaveASession() = runTest {
        val server = MockWebServer()
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START))
        server.start()
        try {
            val store = MemorySessionStore()
            val result = AuthRepository(server.auth(), store).verify("login", "+263771234567", "123456")
            assertEquals(ApiError.Network, (result as ApiResult.Err).error)
            assertNull(store.read())
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun verifySavesTheSession() = runTest {
        val server = MockWebServer()
        server.enqueue(session("access-1", "refresh-1"))
        server.start()
        try {
            val store = MemorySessionStore()
            val result = AuthRepository(server.auth(), store).verify("login", "+263771234567", "123456")
            assertTrue(result is ApiResult.Ok)
            assertEquals("access-1", store.read()?.accessToken)
            assertEquals("refresh-1", store.read()?.refreshToken)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun refreshRotatesTheSessionAndRetriesOnce() = runTest {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(401))
        server.enqueue(session("access-2", "refresh-2"))
        server.enqueue(json(ONBOARDING))
        server.start()
        try {
            val store = MemorySessionStore(AuthSession("access-1", "refresh-1", "soon", "later"))
            val riders = server.riders(store)
            val onboarding = riders.onboarding()
            assertEquals("APPROVED", onboarding.approvalStatus)
            assertEquals("refresh-2", store.read()?.refreshToken)
            server.takeRequest()
            val refresh = server.takeRequest()
            assertEquals("/auth/session/refresh", refresh.path)
            assertTrue(refresh.body.readUtf8().contains("refresh-1"))
            assertEquals("Bearer access-2", server.takeRequest().getHeader("Authorization"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun replacedSessionClearsCredentialsAndDoesNotRefreshAgain() = runTest {
        val server = MockWebServer()
        val replaced = """{"message":"${DeviceReplacementNotice.MESSAGE}","error":"Unauthorized","statusCode":401}"""
        server.enqueue(json(replaced, 401))
        server.enqueue(json(replaced, 401))
        server.start()
        try {
            DeviceReplacementNotice.clear()
            val store = MemorySessionStore(AuthSession("access-1", "refresh-1", "soon", "later"))
            val result = apiCall { server.riders(store).onboarding() }
            val error = (result as ApiResult.Err).error
            assertTrue(error is ApiError.SignedInElsewhere)
            assertEquals(DeviceReplacementNotice.MESSAGE, error.text())
            assertNull(store.read())
            assertEquals(DeviceReplacementNotice.MESSAGE, DeviceReplacementNotice.peek())
            assertEquals(1, server.refreshCount())
        } finally {
            DeviceReplacementNotice.clear()
            server.shutdown()
        }
    }

    @Test
    fun failedRefreshClearsTheSession() = runTest {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(401))
        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"message":"Unauthorized"}""").addHeader("Content-Type", "application/json"))
        server.start()
        try {
            DeviceReplacementNotice.clear()
            val store = MemorySessionStore(AuthSession("access-1", "refresh-1", "soon", "later"))
            val result = apiCall { server.riders(store).onboarding() }
            assertEquals("Your session has ended. Sign in again.", (result as ApiResult.Err).error.text())
            assertNull(store.read())
            assertEquals(DeviceReplacementNotice.EXPIRED_MESSAGE, DeviceReplacementNotice.peek())
            assertEquals(1, server.refreshCount())
        } finally {
            DeviceReplacementNotice.clear()
            server.shutdown()
        }
    }

    @Test
    fun refreshServerFailureKeepsTheSession() = runTest {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(401))
        server.enqueue(MockResponse().setResponseCode(500).setBody("""{"message":"unavailable"}""").addHeader("Content-Type", "application/json"))
        server.start()
        try {
            val store = MemorySessionStore(AuthSession("access-1", "refresh-1", "soon", "later"))
            val result = apiCall { server.riders(store).onboarding() }
            assertEquals("The server could not refresh your session. Try again.", (result as ApiResult.Err).error.text())
            assertEquals("refresh-1", store.read()?.refreshToken)
            assertEquals(1, server.refreshCount())
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun refreshTimeoutKeepsTheSessionAndDoesNotSendTheTokenAgain() = runTest {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(401))
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        server.enqueue(MockResponse().setResponseCode(401))
        server.start()
        try {
            val store = MemorySessionStore(AuthSession("access-1", "refresh-1", "soon", "later"))
            val riders = server.riders(store, timeoutSeconds = 1)
            val first = apiCall { riders.onboarding() }
            val second = apiCall { riders.onboarding() }
            val firstError = (first as ApiResult.Err).error
            val secondError = (second as ApiResult.Err).error
            assertEquals(ApiError.SessionUncertain, firstError)
            assertEquals(ApiError.SessionUncertain, secondError)
            assertEquals("Your session could not be restored safely.", firstError.text())
            assertFalse(isConnectionFailure(firstError.text()))
            assertTrue(store.refreshUncertain.value)
            assertEquals("refresh-1", store.read()?.refreshToken)
            assertEquals(1, server.refreshCount())
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun concurrentUnauthorizedResponsesShareOneRefresh() = runTest {
        val server = MockWebServer()
        val oldTokenSeen = CountDownLatch(2)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                if (path.endsWith("/auth/session/refresh")) {
                    return session("access-2", "refresh-2")
                }
                if (request.getHeader("Authorization") == "Bearer access-1") {
                    oldTokenSeen.countDown()
                    oldTokenSeen.await(5, TimeUnit.SECONDS)
                    return MockResponse().setResponseCode(401)
                }
                return json(ONBOARDING)
            }
        }
        server.start()
        try {
            val store = MemorySessionStore(AuthSession("access-1", "refresh-1", "soon", "later"))
            val riders = server.riders(store)
            val results = coroutineScope {
                List(2) { async { apiCall { riders.onboarding() } } }.awaitAll()
            }
            assertTrue(results.all { it is ApiResult.Ok })
            assertEquals("refresh-2", store.read()?.refreshToken)
            assertEquals(1, server.refreshCount())
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun verifyReportsAStorageFailure() = runTest {
        val server = MockWebServer()
        server.enqueue(session("access-1", "refresh-1"))
        server.start()
        try {
            val store = RejectingSessionStore()
            val result = AuthRepository(server.auth(), store).verify("login", "+263771234567", "123456")
            assertEquals(SessionStorageException.MESSAGE, (result as ApiResult.Err).error.text())
            assertNull(store.read())
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun logoutClearsTheStoredSession() = runTest {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(500))
        server.start()
        try {
            val store = MemorySessionStore(AuthSession("access-1", "refresh-1", "soon", "later"))
            AuthRepository(server.auth(), store).logout()
            assertNull(store.read())
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun uncertainRefreshIsNotReplayedAfterANewProcess() = runTest {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(401))
        server.start()
        try {
            val store = MemorySessionStore(AuthSession("access-1", "refresh-1", "soon", "later"))
            store.markRefreshUncertain()
            val result = apiCall { server.riders(store).onboarding() }
            assertEquals(ApiError.SessionUncertain, (result as ApiResult.Err).error)
            assertEquals("refresh-1", store.read()?.refreshToken)
            assertTrue(store.refreshUncertain.value)
            assertEquals(0, server.refreshCount())
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun signInAgainClearsTheUncertainSession() = runTest {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(204))
        server.start()
        try {
            val store = MemorySessionStore(AuthSession("access-1", "refresh-1", "soon", "later"))
            store.markRefreshUncertain()
            AuthRepository(server.auth(), store).logout()
            assertNull(store.read())
            assertFalse(store.refreshUncertain.value)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun savedSignInClearsAnUncertainRefresh() = runTest {
        val server = MockWebServer()
        server.enqueue(session("access-2", "refresh-2"))
        server.start()
        try {
            val store = MemorySessionStore(AuthSession("access-1", "refresh-1", "soon", "later"))
            store.markRefreshUncertain()
            val result = AuthRepository(server.auth(), store).verify("login", "+263771234567", "123456")
            assertTrue(result is ApiResult.Ok)
            assertEquals("refresh-2", store.read()?.refreshToken)
            assertFalse(store.refreshUncertain.value)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun ordinaryNetworkFailureStaysANetworkFailure() = runTest {
        val server = MockWebServer()
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START))
        server.start()
        try {
            val store = MemorySessionStore(AuthSession("access-1", "refresh-1", "soon", "later"))
            val result = apiCall { server.riders(store).onboarding() }
            val error = (result as ApiResult.Err).error
            assertEquals(ApiError.Network, error)
            assertTrue(isConnectionFailure(error.text()))
            assertEquals("refresh-1", store.read()?.refreshToken)
            assertFalse(store.refreshUncertain.value)
            assertEquals(0, server.refreshCount())
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun forbiddenAndServerFailuresStayDistinctFromANetworkLoss() = runTest {
        val server = MockWebServer()
        server.enqueue(json("""{"message":"Rider access is required."}""", 403))
        server.enqueue(MockResponse().setResponseCode(401))
        server.enqueue(MockResponse().setResponseCode(500).setBody("""{"message":"unavailable"}""").addHeader("Content-Type", "application/json"))
        server.start()
        try {
            val store = MemorySessionStore(AuthSession("access-1", "refresh-1", "soon", "later"))
            val riders = server.riders(store)
            val forbidden = apiCall { riders.onboarding() }
            val unavailable = apiCall { riders.onboarding() }
            val forbiddenError = (forbidden as ApiResult.Err).error
            val unavailableError = (unavailable as ApiResult.Err).error
            assertEquals(ApiError.Forbidden, forbiddenError)
            assertEquals("Rider access is required.", forbiddenError.text())
            assertEquals("The server could not refresh your session. Try again.", unavailableError.text())
            assertFalse(isConnectionFailure(forbiddenError.text()))
            assertFalse(isConnectionFailure(unavailableError.text()))
            assertFalse(store.refreshUncertain.value)
            assertEquals("refresh-1", store.read()?.refreshToken)
            assertEquals(1, server.refreshCount())
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun acceptRetriesTheSameIdempotencyKey() = runTest {
        val server = MockWebServer()
        val expired = json("""{"message":"This offer has expired"}""", 409)
        server.enqueue(expired)
        server.enqueue(json("""{"message":"This offer has expired"}""", 409))
        server.start()
        try {
            val riders = retrofit(server.url("/").toString(), httpClient()).create(RiderService::class.java)
            val keys = AcceptKeys()
            val first = apiCall { riders.accept("assignment-1", keys.keyFor("assignment-1")) }
            val second = apiCall { riders.accept("assignment-1", keys.keyFor("assignment-1")) }
            assertEquals("This offer has expired", (first as ApiResult.Err).error.text())
            assertEquals("This offer has expired", (second as ApiResult.Err).error.text())
            val firstKey = server.takeRequest().getHeader("Idempotency-Key")
            val secondKey = server.takeRequest().getHeader("Idempotency-Key")
            assertEquals(firstKey, secondKey)
            assertTrue(!firstKey.isNullOrBlank())
        } finally {
            server.shutdown()
        }
    }
}

private const val ONBOARDING = """{"licenceVerificationStatus":"VERIFIED","approvalStatus":"APPROVED","availability":"AVAILABLE","verifiedMotorcycleCount":1,"activeVerifiedMotorcycle":true}"""

private fun json(body: String, code: Int = 200): MockResponse {
    return MockResponse().setResponseCode(code).setBody(body).addHeader("Content-Type", "application/json")
}

private fun session(access: String, refresh: String): MockResponse {
    return json("""{"accessToken":"$access","refreshToken":"$refresh","accessTokenExpiresAt":"soon","refreshTokenExpiresAt":"later"}""")
}

private fun MockWebServer.auth(): AuthService {
    return retrofit(url("/").toString(), httpClient()).create(AuthService::class.java)
}

private fun MockWebServer.riders(store: SessionStore, timeoutSeconds: Long = 15): RiderService {
    val refreshApi = retrofit(url("/").toString(), httpClient { callTimeout(timeoutSeconds, TimeUnit.SECONDS) })
        .create(AuthService::class.java)
    val client = httpClient {
        callTimeout(timeoutSeconds, TimeUnit.SECONDS)
        addInterceptor(com.riders.rider.core.network.SessionRequestInterceptor(store))
        addNetworkInterceptor(com.riders.rider.core.network.SessionNetworkInterceptor(store))
        authenticator(RefreshAuthenticator(store) { refreshToken ->
            performRefresh { refreshApi.refresh(RefreshRequest(refreshToken)).toSession() }
        })
    }
    return retrofit(url("/").toString(), com.riders.rider.core.network.sessionBoundCalls(client, store)).create(RiderService::class.java)
}

private fun MockWebServer.refreshCount(): Int {
    var refreshes = 0
    repeat(requestCount) {
        if (takeRequest().path?.endsWith("/auth/session/refresh") == true) {
            refreshes += 1
        }
    }
    return refreshes
}

private class RejectingSessionStore : SessionStore {
    override val identity = MutableStateFlow("rejecting-session").asStateFlow()
    override fun replaceIfCurrent(expected: com.riders.rider.core.session.SessionSnapshot, session: AuthSession) = false
    private val state = MutableStateFlow<AuthSession?>(null)
    private val uncertain = MutableStateFlow(false)
    override val session: StateFlow<AuthSession?> = state.asStateFlow()
    override val refreshUncertain: StateFlow<Boolean> = uncertain.asStateFlow()
    override fun read(): AuthSession? = state.value
    override fun write(session: AuthSession): Boolean = false
    override fun clear() {
        state.value = null
        uncertain.value = false
    }
    override fun markRefreshUncertain() {
        uncertain.value = true
    }
}

private fun SessionResponse.toSession(): AuthSession {
    return AuthSession(accessToken, refreshToken, accessTokenExpiresAt, refreshTokenExpiresAt)
}
