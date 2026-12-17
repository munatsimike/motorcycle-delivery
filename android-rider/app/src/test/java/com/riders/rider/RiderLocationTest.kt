package com.riders.rider

import com.riders.rider.core.network.ApiError
import com.riders.rider.feature.availability.RiderLocationHub
import com.riders.rider.feature.availability.domain.FixVerdict
import com.riders.rider.feature.availability.domain.GpsFix
import com.riders.rider.feature.availability.domain.LOCATION_MAX_ACCURACY_METERS
import com.riders.rider.feature.availability.domain.LOCATION_MAX_FIX_AGE_MS
import com.riders.rider.feature.availability.domain.LocationCommand
import com.riders.rider.feature.availability.domain.LocationFreshness
import com.riders.rider.feature.availability.domain.LocationPower
import com.riders.rider.feature.availability.domain.LocationRelay
import com.riders.rider.feature.availability.domain.LOCATION_FRESH_MS
import com.riders.rider.feature.availability.domain.SIMULATED_LOCATION_MESSAGE
import com.riders.rider.feature.availability.domain.PROCESS_EXIT_USER_REQUESTED
import com.riders.rider.feature.availability.domain.automaticLocationRestoreSuppressed
import com.riders.rider.feature.availability.domain.evaluateDispatchFix
import com.riders.rider.feature.availability.domain.reportsSimulatedLocation
import com.riders.rider.feature.availability.domain.retainGenuineFix
import com.riders.rider.feature.availability.domain.simulatedFlagAfter
import com.riders.rider.feature.delivery.domain.GeoPoint
import com.riders.rider.feature.delivery.domain.blockedDeliveryConfirmationMessage
import com.riders.rider.feature.delivery.domain.riderReachedDropoff
import com.riders.rider.feature.delivery.domain.riderReachedPickup
import com.riders.rider.feature.delivery.domain.v2ActionLabel
import com.riders.rider.feature.delivery.domain.v2TapTarget
import com.riders.rider.feature.offers.domain.requestPickupEtaLabel
import com.riders.rider.feature.availability.domain.commandAfterUploadFailure
import com.riders.rider.feature.availability.domain.isDispatchUsable
import com.riders.rider.feature.availability.domain.locationIsFresh
import com.riders.rider.feature.availability.domain.locationSharingDecision
import com.riders.rider.feature.availability.domain.locationStatuses
import com.riders.rider.feature.availability.domain.locationUpdatePolicy
import com.riders.rider.feature.availability.domain.SharingAction
import com.riders.rider.feature.availability.domain.LocationNotice
import com.riders.rider.feature.availability.domain.LocationOnlineRequest
import com.riders.rider.feature.availability.domain.LocationPermissionAction
import com.riders.rider.feature.availability.domain.LocationUploadFailure
import com.riders.rider.feature.availability.domain.LOCATION_ACQUISITION_GRACE_MS
import com.riders.rider.feature.availability.domain.classifyLocationNotice
import com.riders.rider.feature.availability.domain.locationAcquisitionOpen
import com.riders.rider.feature.availability.domain.locationPermissionAction
import com.riders.rider.feature.availability.domain.shouldRequestLocationForSharing
import com.riders.rider.feature.availability.domain.showsLocationPermissionCard
import com.riders.rider.feature.availability.domain.locationSharingPaused
import com.riders.rider.feature.availability.domain.NEWER_RIDER_LOCATION
import com.riders.rider.feature.availability.domain.locationUploadFailure
import com.riders.rider.feature.availability.domain.riderLocationWriteKept
import com.riders.rider.feature.availability.domain.noticeAfterConnectivityRestored
import com.riders.rider.feature.availability.domain.resumeLocationSharing
import com.riders.rider.feature.availability.LocationServiceGate
import com.riders.rider.feature.availability.domain.sharingRecovery
import com.riders.rider.feature.availability.domain.shouldRequestAcceptFix
import com.riders.rider.feature.availability.domain.shouldShareLocation
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RiderLocationTest {
    @Test
    fun availableStartsLocationSharing() {
        assertTrue(shouldShareLocation(hasSession = true, permissionGranted = true, receivingRequests = true))
        assertTrue(
            shouldShareLocation(
                hasSession = true,
                permissionGranted = true,
                receivingRequests = null,
                availability = "AVAILABLE",
            ),
        )
        val policy = locationUpdatePolicy()
        assertEquals(LocationPower.Balanced, policy.power)
        assertEquals(30_000L, policy.intervalMillis)
        assertTrue(policy.intervalMillis + policy.maxUpdateDelayMillis < LOCATION_FRESH_MS)
    }

    @Test
    fun locationUploadsWhileReceivingOrACommittedParcelRemains() {
        assertTrue(shouldShareLocation(hasSession = true, permissionGranted = true, receivingRequests = true))
        assertFalse(shouldShareLocation(hasSession = true, permissionGranted = true, receivingRequests = false, availability = "AVAILABLE"))
        assertFalse(shouldShareLocation(hasSession = true, permissionGranted = true, receivingRequests = false, availability = "OFFLINE"))
        assertFalse(shouldShareLocation(hasSession = true, permissionGranted = true, receivingRequests = null, availability = "OFFLINE"))
        assertTrue(
            shouldShareLocation(
                hasSession = true,
                permissionGranted = true,
                receivingRequests = false,
                deliveryStatuses = listOf("RIDER_ASSIGNED"),
                availability = "AVAILABLE",
            ),
        )
        assertTrue(
            shouldShareLocation(
                hasSession = true,
                permissionGranted = true,
                receivingRequests = false,
                deliveryStatuses = listOf("COLLECTING"),
                availability = "OFFLINE",
            ),
        )
        assertTrue(
            shouldShareLocation(
                hasSession = true,
                permissionGranted = true,
                receivingRequests = false,
                deliveryStatuses = listOf("RIDER_ASSIGNED", "COLLECTED", "OUT_FOR_DELIVERY"),
            ),
        )
        assertTrue(
            shouldShareLocation(
                hasSession = true,
                permissionGranted = true,
                receivingRequests = false,
                deliveryStatuses = listOf("COLLECTING"),
            ),
        )
        assertTrue(
            shouldShareLocation(
                hasSession = true,
                permissionGranted = true,
                receivingRequests = false,
                deliveryStatuses = listOf("DELIVERED", "COLLECTED"),
            ),
        )
        assertFalse(
            shouldShareLocation(
                hasSession = true,
                permissionGranted = true,
                receivingRequests = false,
                deliveryStatuses = listOf("DELIVERED", "CANCELLED", "RELEASED"),
            ),
        )
        assertTrue(
            shouldShareLocation(
                hasSession = true,
                permissionGranted = true,
                receivingRequests = false,
                deliveryStatuses = listOf("ASSIGNED", "PICKED_UP", "IN_TRANSIT"),
                availability = "BUSY",
            ),
        )
    }

    @Test
    fun offlineStopsLocationSharing() {
        assertFalse(shouldShareLocation(hasSession = true, permissionGranted = true, receivingRequests = null, availability = "OFFLINE"))
        assertFalse(shouldShareLocation(hasSession = true, permissionGranted = true, receivingRequests = true, availability = "OFFLINE"))
        assertTrue(
            shouldShareLocation(
                hasSession = true,
                permissionGranted = true,
                receivingRequests = true,
                deliveryStatuses = listOf("COLLECTING"),
                availability = "OFFLINE",
            ),
        )
    }

    @Test
    fun aFailedLocationRefreshKeepsSharingForACachedCollectingParcel() {
        val cached = locationStatuses(fetchSucceeded = false, fetched = emptyList(), cached = listOf("COLLECTING"))
        assertTrue(
            shouldShareLocation(
                hasSession = true,
                permissionGranted = true,
                receivingRequests = null,
                deliveryStatuses = cached,
                availability = "OFFLINE",
            ),
        )
        val cleared = locationStatuses(fetchSucceeded = true, fetched = emptyList(), cached = listOf("COLLECTING"))
        assertFalse(
            shouldShareLocation(
                hasSession = true,
                permissionGranted = true,
                receivingRequests = null,
                deliveryStatuses = cleared,
                availability = "OFFLINE",
            ),
        )
        assertFalse(
            shouldShareLocation(
                hasSession = true,
                permissionGranted = true,
                receivingRequests = true,
                deliveryStatuses = locationStatuses(fetchSucceeded = false, fetched = emptyList(), cached = emptyList()),
                availability = "OFFLINE",
            ),
        )
    }

    @Test
    fun aTemporaryOnboardingFailureKeepsSharingForAConfirmedAssignment() {
        assertTrue(
            locationSharingDecision(
                hasSession = true,
                permissionGranted = true,
                onboardingReached = false,
                receivingRequests = null,
                availability = "OFFLINE",
                assignmentFetchSucceeded = true,
                fetchedStatuses = listOf("COLLECTING"),
                confirmedStatuses = emptyList(),
                confirmedThisProcess = true,
            ),
        )
        assertTrue(
            locationSharingDecision(
                hasSession = true,
                permissionGranted = true,
                onboardingReached = false,
                receivingRequests = null,
                availability = null,
                assignmentFetchSucceeded = false,
                fetchedStatuses = emptyList(),
                confirmedStatuses = listOf("COLLECTING"),
                confirmedThisProcess = true,
            ),
        )
    }

    @Test
    fun anUnconfirmedRestartDoesNotShareFromStaleAssignments() {
        assertFalse(
            locationSharingDecision(
                hasSession = true,
                permissionGranted = true,
                onboardingReached = false,
                receivingRequests = null,
                availability = null,
                assignmentFetchSucceeded = false,
                fetchedStatuses = emptyList(),
                confirmedStatuses = listOf("COLLECTING"),
                confirmedThisProcess = false,
            ),
        )
        assertFalse(
            locationSharingDecision(
                hasSession = true,
                permissionGranted = true,
                onboardingReached = true,
                receivingRequests = null,
                availability = "OFFLINE",
                assignmentFetchSucceeded = true,
                fetchedStatuses = emptyList(),
                confirmedStatuses = listOf("COLLECTING"),
                confirmedThisProcess = true,
            ),
        )
    }

    @Test
    fun logoutSessionExpiryAndPermissionLossStopSharing() {
        assertFalse(
            locationSharingDecision(
                hasSession = false,
                permissionGranted = true,
                onboardingReached = true,
                receivingRequests = true,
                availability = "AVAILABLE",
                assignmentFetchSucceeded = true,
                fetchedStatuses = listOf("COLLECTING"),
                confirmedStatuses = listOf("COLLECTING"),
                confirmedThisProcess = true,
            ),
        )
        assertFalse(
            locationSharingDecision(
                hasSession = true,
                permissionGranted = true,
                onboardingReached = true,
                receivingRequests = true,
                availability = "AVAILABLE",
                assignmentFetchSucceeded = true,
                fetchedStatuses = listOf("COLLECTING"),
                confirmedStatuses = listOf("COLLECTING"),
                confirmedThisProcess = true,
                authoritativeStop = true,
            ),
        )
        assertFalse(
            locationSharingDecision(
                hasSession = true,
                permissionGranted = false,
                onboardingReached = true,
                receivingRequests = true,
                availability = "AVAILABLE",
                assignmentFetchSucceeded = true,
                fetchedStatuses = listOf("COLLECTING"),
                confirmedStatuses = listOf("COLLECTING"),
                confirmedThisProcess = true,
            ),
        )
    }

    @Test
    fun busyWithoutACommitmentStopsLocationSharing() {
        assertFalse(shouldShareLocation(hasSession = true, permissionGranted = true, receivingRequests = null, availability = "BUSY"))
        assertFalse(shouldShareLocation(hasSession = true, permissionGranted = true, receivingRequests = false, availability = "BUSY"))
    }

    @Test
    fun sessionInvalidationStopsSharing() {
        assertFalse(shouldShareLocation(hasSession = false, permissionGranted = true, receivingRequests = true))
        assertEquals(LocationCommand.Stop, commandAfterUploadFailure(ApiError.SessionEnded))
        assertEquals(LocationCommand.Stop, commandAfterUploadFailure(ApiError.SignedInElsewhere))
        assertEquals(LocationCommand.Stop, commandAfterUploadFailure(ApiError.Forbidden))
        assertEquals(LocationCommand.KeepSharing, commandAfterUploadFailure(ApiError.Network))
    }

    @Test
    fun permissionLossStopsSharing() {
        assertFalse(shouldShareLocation(hasSession = true, permissionGranted = false, receivingRequests = true, deliveryStatuses = listOf("COLLECTING")))
    }

    @Test
    fun serviceRestartRequiresSessionAndServerAvailability() {
        assertFalse(
            resumeLocationSharing(
                hasSession = true,
                permissionGranted = true,
                serverAvailability = null,
                receivingRequests = null,
                deliveryStatuses = emptyList(),
                locallyEnabled = true,
            ),
        )
        assertFalse(
            resumeLocationSharing(
                hasSession = false,
                permissionGranted = true,
                serverAvailability = "AVAILABLE",
                receivingRequests = true,
                deliveryStatuses = emptyList(),
                locallyEnabled = true,
            ),
        )
        assertFalse(
            resumeLocationSharing(
                hasSession = true,
                permissionGranted = true,
                serverAvailability = "BUSY",
                receivingRequests = null,
                deliveryStatuses = emptyList(),
                locallyEnabled = true,
            ),
        )
        assertTrue(
            resumeLocationSharing(
                hasSession = true,
                permissionGranted = true,
                serverAvailability = "AVAILABLE",
                receivingRequests = null,
                deliveryStatuses = emptyList(),
                locallyEnabled = false,
            ),
        )
        assertTrue(
            resumeLocationSharing(
                hasSession = true,
                permissionGranted = true,
                serverAvailability = "OFFLINE",
                receivingRequests = false,
                deliveryStatuses = listOf("OUT_FOR_DELIVERY"),
                locallyEnabled = false,
            ),
        )
    }

    @Test
    fun automaticRestoreSkipsAUserRequestedExit() {
        assertEquals(false, automaticLocationRestoreSuppressed(null))
        assertEquals(false, automaticLocationRestoreSuppressed(0))
        assertEquals(true, automaticLocationRestoreSuppressed(PROCESS_EXIT_USER_REQUESTED))
    }

    @Test
    fun visibleRecoveryDoesNotStartFromAFailedRefresh() {
        assertEquals(
            SharingAction.Keep,
            sharingRecovery(
                serverReached = false,
                shouldShare = false,
                permissionGranted = true,
                serviceRunning = false,
                uploadFresh = false,
                userRetry = false,
            ),
        )
        assertEquals(
            SharingAction.Start,
            sharingRecovery(
                serverReached = true,
                shouldShare = true,
                permissionGranted = true,
                serviceRunning = false,
                uploadFresh = false,
                userRetry = false,
            ),
        )
        assertEquals(
            SharingAction.Keep,
            sharingRecovery(
                serverReached = true,
                shouldShare = true,
                permissionGranted = true,
                serviceRunning = true,
                uploadFresh = false,
                userRetry = false,
            ),
        )
        assertEquals(
            SharingAction.Start,
            sharingRecovery(
                serverReached = true,
                shouldShare = true,
                permissionGranted = true,
                serviceRunning = true,
                uploadFresh = false,
                userRetry = true,
            ),
        )
        assertEquals(
            SharingAction.Stop,
            sharingRecovery(
                serverReached = true,
                shouldShare = false,
                permissionGranted = true,
                serviceRunning = true,
                uploadFresh = true,
                userRetry = false,
            ),
        )
        assertEquals(
            SharingAction.Keep,
            sharingRecovery(
                serverReached = true,
                shouldShare = true,
                permissionGranted = false,
                serviceRunning = false,
                uploadFresh = false,
                userRetry = true,
            ),
        )
    }

    @Test
    fun locationWarningClearsOnlyWhenSharingIsHealthy() {
        assertTrue(
            locationSharingPaused(
                serverReached = true,
                shouldShare = true,
                permissionGranted = true,
                serviceRunning = false,
                uploadFresh = false,
                previouslyEnabled = true,
            ),
        )
        assertTrue(
            locationSharingPaused(
                serverReached = true,
                shouldShare = true,
                permissionGranted = true,
                serviceRunning = true,
                uploadFresh = false,
                previouslyEnabled = true,
            ),
        )
        assertTrue(
            locationSharingPaused(
                serverReached = false,
                shouldShare = false,
                permissionGranted = true,
                serviceRunning = false,
                uploadFresh = false,
                previouslyEnabled = true,
            ),
        )
        assertFalse(
            locationSharingPaused(
                serverReached = false,
                shouldShare = false,
                permissionGranted = true,
                serviceRunning = false,
                uploadFresh = false,
                previouslyEnabled = false,
            ),
        )
        assertFalse(
            locationSharingPaused(
                serverReached = true,
                shouldShare = true,
                permissionGranted = true,
                serviceRunning = true,
                uploadFresh = true,
                previouslyEnabled = true,
            ),
        )
        assertFalse(
            locationSharingPaused(
                serverReached = true,
                shouldShare = false,
                permissionGranted = true,
                serviceRunning = false,
                uploadFresh = false,
                previouslyEnabled = true,
            ),
        )
    }

    @Test
    fun freshLocationIsRequiredBeforeAcceptingOffers() {
        val freshness = LocationFreshness()
        assertFalse(freshness.canAccept(1_000L))
        assertFalse(locationIsFresh(60_000L, confirmedAtMillis = 0L))
        freshness.markConfirmed(1_000L)
        assertTrue(freshness.canAccept(60_999L))
        assertFalse(freshness.canAccept(61_000L))
        freshness.invalidate()
        assertFalse(freshness.canAccept(61_000L))
    }

    @Test
    fun poorOrStaleFixesAreNotUploaded() = runTest {
        var now = 0L
        val relay = LocationRelay(clock = { now })
        val fix = GpsFix(-17.8252, 31.0335)
        var attempts = 0
        var uploads = 0
        assertFalse(relay.handle(active = true, fix, ageMillis = 46_000L, accuracyMeters = 20f) { attempts += 1; true })
        assertFalse(relay.handle(active = true, fix, ageMillis = 1_000L, accuracyMeters = 2_000f) { attempts += 1; true })
        assertEquals(0, attempts)
        assertTrue(isDispatchUsable(1_000L, 100f))
        assertTrue(relay.handle(active = true, fix, ageMillis = 1_000L, accuracyMeters = 100f) { attempts += 1; uploads += 1; true })
        assertFalse(relay.handle(active = true, fix, ageMillis = 1_000L, accuracyMeters = 100f) { attempts += 1; true })
        now += 25_000L
        assertFalse(relay.handle(active = true, fix, ageMillis = 1_000L, accuracyMeters = 100f) { attempts += 1; false })
        now += 10_000L
        assertTrue(relay.handle(active = true, fix, ageMillis = 1_000L, accuracyMeters = 100f) { attempts += 1; uploads += 1; true })
        assertEquals(3, attempts)
        assertEquals(2, uploads)
    }

    @Test
    fun aStaleAcceptAsksForOneFixOnlyWhileAvailable() {
        assertTrue(shouldRequestAcceptFix("AVAILABLE", locationIsFresh = false))
        assertFalse(shouldRequestAcceptFix("AVAILABLE", locationIsFresh = true))
        assertFalse(shouldRequestAcceptFix("BUSY", locationIsFresh = false))
        assertFalse(shouldRequestAcceptFix("OFFLINE", locationIsFresh = false))
        assertFalse(shouldRequestAcceptFix(null, locationIsFresh = false))
    }

    @Test
    fun locationNoticeMatchesTheKnownFailure() {
        assertEquals(LocationNotice.PermissionMissing, classify(permissionGranted = false))
        assertEquals(LocationNotice.LocationDisabled, classify(providersEnabled = false, sawUnusableFix = true))
        assertEquals(LocationNotice.WaitingForFix, classify())
        assertEquals(LocationNotice.FixUnavailable, classify(sawUnusableFix = true))
        assertEquals(LocationNotice.WaitingForFix, classify(sawUnusableFix = true, nowMillis = 1_000L, acquisitionStartedAtMillis = 1_000L))
        assertEquals(
            LocationNotice.FixUnavailable,
            classify(
                sawUnusableFix = true,
                nowMillis = 1_000L + LOCATION_ACQUISITION_GRACE_MS,
                acquisitionStartedAtMillis = 1_000L,
            ),
        )
        assertEquals(LocationNotice.PermissionMissing, classify(permissionGranted = false, nowMillis = 0L, acquisitionStartedAtMillis = 0L))
        assertEquals(LocationNotice.LocationDisabled, classify(providersEnabled = false, nowMillis = 0L, acquisitionStartedAtMillis = 0L))
        assertNull(classify(uploadFresh = true, sawUnusableFix = true, nowMillis = 2_000L, acquisitionStartedAtMillis = 1_000L))
        assertTrue(locationAcquisitionOpen(14_999L, 0L))
        assertFalse(locationAcquisitionOpen(15_000L, 0L))
        assertTrue(locationAcquisitionOpen(20_000L, 10_000L))
        assertEquals(LocationNotice.WaitingForFix, classify(nowMillis = 1_000L, acquisitionStartedAtMillis = 1_000L))
        assertEquals(LocationNotice.FixUnavailable, classify(nowMillis = 16_000L, acquisitionStartedAtMillis = 1_000L))
        assertEquals(LocationNotice.NoInternet, classify(failure = LocationUploadFailure.Network))
        assertEquals(
            LocationNotice.WaitingForFix,
            classify(
                failure = LocationUploadFailure.Network,
                networkDisconnected = false,
                nowMillis = 1_000L,
                acquisitionStartedAtMillis = 1_000L,
            ),
        )
        assertEquals(
            LocationNotice.NoInternet,
            classify(
                failure = LocationUploadFailure.Network,
                networkDisconnected = true,
                nowMillis = 1_000L,
                acquisitionStartedAtMillis = 1_000L,
            ),
        )
        assertEquals(LocationNotice.UploadPending, classify(failure = LocationUploadFailure.Recoverable))
        assertEquals(LocationNotice.ServiceStopped, classify(serviceRunning = false))
        val first = LocationServiceGate.beginStart()
        val replacement = LocationServiceGate.beginStart()
        assertFalse(LocationServiceGate.applies(first))
        assertTrue(LocationServiceGate.applies(replacement))
        assertFalse(LocationServiceGate.isRunning())
        LocationServiceGate.confirmRunning(first)
        assertFalse(LocationServiceGate.isRunning())
        LocationServiceGate.confirmRunning(replacement)
        assertTrue(LocationServiceGate.isRunning())
        LocationServiceGate.fail(first)
        assertTrue(LocationServiceGate.isRunning())
        LocationServiceGate.fail(replacement)
        assertFalse(LocationServiceGate.isRunning())
        assertTrue(LocationServiceGate.isFailed(replacement))
        assertFalse(LocationServiceGate.applies(first))
        val restarted = LocationServiceGate.beginStart()
        LocationServiceGate.confirmRunning(restarted)
        LocationServiceGate.markStopped(first)
        assertTrue(LocationServiceGate.isRunning())
        LocationServiceGate.markStopped(restarted)
        assertTrue(LocationServiceGate.isStopped(restarted))
        assertFalse(LocationServiceGate.isRunning())
        assertEquals(
            LocationNotice.WaitingForFix,
            classify(
                serviceRunning = false,
                serviceStartPending = true,
                nowMillis = 1_000L,
                acquisitionStartedAtMillis = 1_000L,
            ),
        )
        assertEquals(
            LocationNotice.ServiceStopped,
            classify(serviceRunning = false, serviceStartPending = false),
        )
        assertNull(classify(showWarning = false, serviceRunning = false))
        assertNull(classify(failure = LocationUploadFailure.Rejected, serviceRunning = false))
        assertEquals(LocationNotice.FixUnavailable, classify(serverReached = false, sharingRequired = false))
        assertNull(
            classify(
                uploadFresh = true,
                failure = LocationUploadFailure.None,
                sawUnusableFix = false,
            ),
        )
    }

    @Test
    fun aStaleAskedFlagDoesNotPreventTheAutomaticRequest() {
        val action = locationPermissionAction(granted = false, shouldShowRationale = false)
        assertEquals(LocationPermissionAction.Request, action)
        assertTrue(shouldRequestLocationForSharing(action, disclosureAccepted = true, automaticRequestHandled = false))
    }

    @Test
    fun theLocationStateStaysVisibleBeforeAndAfterTheAutomaticRequest() {
        val action = LocationPermissionAction.Request
        assertTrue(shouldRequestLocationForSharing(action, disclosureAccepted = true, automaticRequestHandled = false))
        assertTrue(showsLocationPermissionCard(action, disclosureAccepted = true, permissionNeeded = false))
        assertFalse(shouldRequestLocationForSharing(action, disclosureAccepted = true, automaticRequestHandled = true))
        assertTrue(showsLocationPermissionCard(action, disclosureAccepted = true, permissionNeeded = false))
        assertFalse(showsLocationPermissionCard(LocationPermissionAction.None, disclosureAccepted = true, permissionNeeded = true))
    }

    @Test
    fun dismissingTheDialogDoesNotAutomaticallyReopenIt() {
        val action = locationPermissionAction(granted = false, shouldShowRationale = false, deniedByAndroid = false)
        assertEquals(LocationPermissionAction.Request, action)
        assertFalse(shouldRequestLocationForSharing(action, disclosureAccepted = true, automaticRequestHandled = true))
    }

    @Test
    fun aDenialWithRationaleStillAllowsAManualRetry() {
        assertEquals(
            LocationPermissionAction.Request,
            locationPermissionAction(granted = false, shouldShowRationale = true, deniedByAndroid = true),
        )
    }

    @Test
    fun anExplicitPermissionGrantCanGoOnlineOnTheFirstRequestOrAfterDenial() {
        val request = LocationOnlineRequest.AwaitingResult
        assertEquals(LocationOnlineRequest.Granted, request.complete(LocationPermissionAction.None))

        assertEquals(LocationOnlineRequest.None, request.complete(LocationPermissionAction.Request))
        assertEquals(LocationOnlineRequest.None, request.complete(LocationPermissionAction.Settings))
        val afterSettings = locationPermissionAction(
            granted = true,
            shouldShowRationale = false,
            deniedByAndroid = true,
        )
        val settings = LocationOnlineRequest.AwaitingSettings
        assertEquals(LocationOnlineRequest.None, settings.complete(LocationPermissionAction.Settings))
        assertEquals(LocationOnlineRequest.Granted, settings.complete(afterSettings))
    }

    @Test
    fun aPermissionGrantWithoutAnOutstandingRequestCannotGoOnline() {
        assertEquals(
            LocationOnlineRequest.None,
            LocationOnlineRequest.None.complete(LocationPermissionAction.None),
        )
    }

    @Test
    fun aDenialWithoutRationaleKeepsSettingsForAnExplicitAction() {
        val action = locationPermissionAction(granted = false, shouldShowRationale = false, deniedByAndroid = true)
        assertEquals(LocationPermissionAction.Settings, action)
        assertFalse(shouldRequestLocationForSharing(action, disclosureAccepted = true, automaticRequestHandled = false))
        assertTrue(showsLocationPermissionCard(action, disclosureAccepted = true, permissionNeeded = false))
    }

    @Test
    fun aGrantClearsTheSettingsActionAndRevocationAllowsARequestAgain() {
        val granted = locationPermissionAction(granted = true, shouldShowRationale = false, deniedByAndroid = true)
        assertEquals(LocationPermissionAction.None, granted)
        val revoked = locationPermissionAction(
            granted = false,
            shouldShowRationale = false,
            deniedByAndroid = granted == LocationPermissionAction.Settings,
        )
        assertEquals(LocationPermissionAction.Request, revoked)
        assertTrue(shouldRequestLocationForSharing(revoked, disclosureAccepted = true, automaticRequestHandled = false))
    }

    @Test
    fun firstTimeDisclosureGatesTheAutomaticRequestWhileKeepingTheAvailabilityCardVisible() {
        val action = LocationPermissionAction.Request
        assertFalse(shouldRequestLocationForSharing(action, disclosureAccepted = false, automaticRequestHandled = false))
        assertTrue(showsLocationPermissionCard(action, disclosureAccepted = false, permissionNeeded = true))
        assertTrue(shouldRequestLocationForSharing(action, disclosureAccepted = true, automaticRequestHandled = false))
        assertTrue(showsLocationPermissionCard(action, disclosureAccepted = true, permissionNeeded = true))
        assertFalse(showsLocationPermissionCard(action, disclosureAccepted = false, permissionNeeded = false))
        assertTrue(showsLocationPermissionCard(LocationPermissionAction.None, disclosureAccepted = false, permissionNeeded = true))
    }

    @Test
    fun uploadFailuresAreClassifiedWithoutGuessing() {
        assertTrue(riderLocationWriteKept(null))
        assertTrue(riderLocationWriteKept(ApiError.Conflict(NEWER_RIDER_LOCATION)))
        assertFalse(riderLocationWriteKept(ApiError.Network))
        assertFalse(riderLocationWriteKept(ApiError.Conflict("This delivery status cannot be changed")))
        assertEquals(LocationUploadFailure.Network, locationUploadFailure(ApiError.Network))
        assertEquals(LocationUploadFailure.Network, locationUploadFailure(ApiError.Timeout))
        assertEquals(LocationUploadFailure.Rejected, locationUploadFailure(ApiError.SessionEnded))
        assertEquals(LocationUploadFailure.Rejected, locationUploadFailure(ApiError.SignedInElsewhere))
        assertEquals(LocationUploadFailure.Rejected, locationUploadFailure(ApiError.Forbidden))
        assertEquals(LocationUploadFailure.Recoverable, locationUploadFailure(ApiError.Unexpected("upload failed")))
    }

    @Test
    fun connectivityRestoresOnlyANetworkUploadFailure() {
        assertEquals(LocationUploadFailure.Recoverable, noticeAfterConnectivityRestored(LocationUploadFailure.Network))
        assertEquals(LocationUploadFailure.Recoverable, noticeAfterConnectivityRestored(LocationUploadFailure.Recoverable))
        assertEquals(LocationUploadFailure.Rejected, noticeAfterConnectivityRestored(LocationUploadFailure.Rejected))
        assertEquals(LocationUploadFailure.None, noticeAfterConnectivityRestored(LocationUploadFailure.None))
        assertEquals(
            LocationNotice.UploadPending,
            classify(failure = noticeAfterConnectivityRestored(LocationUploadFailure.Network)),
        )
        assertEquals(
            SharingAction.Keep,
            sharingRecovery(
                serverReached = true,
                shouldShare = true,
                permissionGranted = true,
                serviceRunning = true,
                uploadFresh = false,
                userRetry = false,
            ),
        )
    }

    @Test
    fun aRunningServiceIsNotOfferedARestart() {
        assertEquals(LocationNotice.WaitingForFix, classify(serviceRunning = true, uploadFresh = false))
        assertEquals(
            SharingAction.Keep,
            sharingRecovery(
                serverReached = true,
                shouldShare = true,
                permissionGranted = true,
                serviceRunning = true,
                uploadFresh = false,
                userRetry = false,
            ),
        )
        assertEquals(
            SharingAction.Keep,
            sharingRecovery(
                serverReached = true,
                shouldShare = true,
                permissionGranted = false,
                serviceRunning = false,
                uploadFresh = false,
                userRetry = true,
            ),
        )
    }

    @Test
    fun mockDetectionFollowsThePlatformFlagForEachSupportedApi() {
        assertTrue(reportsSimulatedLocation(sdkInt = 24, isMock = false, isFromMockProvider = true))
        assertFalse(reportsSimulatedLocation(sdkInt = 30, isMock = true, isFromMockProvider = false))
        assertTrue(reportsSimulatedLocation(sdkInt = 31, isMock = true, isFromMockProvider = false))
        assertFalse(reportsSimulatedLocation(sdkInt = 36, isMock = false, isFromMockProvider = true))
        assertFalse(reportsSimulatedLocation(sdkInt = 28, isMock = false, isFromMockProvider = false))
    }

    @Test
    fun mockFixesAreRejectedWhileAccuracyAndAgeChecksStayInPlace() {
        assertEquals(FixVerdict.Simulated, evaluateDispatchFix(simulated = true, ageMillis = 1_000L, accuracyMeters = 30f))
        assertEquals(FixVerdict.Accept, evaluateDispatchFix(simulated = false, ageMillis = 1_000L, accuracyMeters = 30f))
        assertEquals(FixVerdict.Accept, evaluateDispatchFix(simulated = false, ageMillis = 1_000L, accuracyMeters = null))
        assertEquals(FixVerdict.Unusable, evaluateDispatchFix(simulated = false, ageMillis = LOCATION_MAX_FIX_AGE_MS + 1, accuracyMeters = 30f))
        assertEquals(
            FixVerdict.Unusable,
            evaluateDispatchFix(simulated = false, ageMillis = 1_000L, accuracyMeters = LOCATION_MAX_ACCURACY_METERS + 1),
        )
    }

    @Test
    fun foregroundBackgroundCachedAndAcceptFixesShareTheSameVerdict() {
        val simulated = evaluateDispatchFix(simulated = true, ageMillis = 1_000L, accuracyMeters = 12f)
        assertEquals(simulated, evaluateDispatchFix(simulated = true, ageMillis = 1_000L, accuracyMeters = 12f))
        assertEquals(FixVerdict.Simulated, simulated)
        val genuine = evaluateDispatchFix(simulated = false, ageMillis = 1_000L, accuracyMeters = 12f)
        assertEquals(FixVerdict.Accept, genuine)
    }

    @Test
    fun aRejectedMockFixDoesNotRefreshFreshnessOrReplaceTheCachedFix() = runTest {
        val freshness = LocationFreshness()
        freshness.markConfirmed(0L)
        var now = 0L
        val relay = LocationRelay(clock = { now })
        val genuine = GpsFix(-17.8001, 31.0501)
        val simulated = GpsFix(0.0, 0.0)
        val uploads = mutableListOf<GpsFix>()
        assertTrue(
            relay.handle(active = true, fix = genuine, ageMillis = 0L, accuracyMeters = 10f, simulated = false) {
                uploads += it
                freshness.markConfirmed(now)
                true
            },
        )
        now = 10_000L
        assertFalse(
            relay.handle(active = true, fix = simulated, ageMillis = 0L, accuracyMeters = 5f, simulated = true) {
                uploads += it
                freshness.markConfirmed(now)
                true
            },
        )
        assertEquals(listOf(genuine), uploads)
        assertTrue(freshness.canAccept(LOCATION_FRESH_MS - 1))
        assertFalse(freshness.canAccept(LOCATION_FRESH_MS))

        val hub = RiderLocationHub()
        hub.publish(genuine, 1_000L)
        val retained = retainGenuineFix(hub.fresh(2_000L), simulated, FixVerdict.Simulated)
        assertEquals(genuine, retained)
        assertEquals(genuine, hub.fresh(2_000L))
        val pickup = GeoPoint(-17.8, 31.05)
        val keptPoint = GeoPoint(retained!!.latitude, retained.longitude)
        assertEquals(requestPickupEtaLabel(keptPoint, pickup), requestPickupEtaLabel(GeoPoint(genuine.latitude, genuine.longitude), pickup))
        assertTrue(riderReachedPickup(keptPoint, pickup))
        assertFalse(riderReachedPickup(GeoPoint(simulated.latitude, simulated.longitude), pickup))
        assertTrue(riderReachedDropoff(keptPoint, pickup))
    }

    @Test
    fun aGenuineFixAfterAMockFixResumesReportingAndClearsTheWarning() = runTest {
        var now = 0L
        val relay = LocationRelay(clock = { now })
        val genuine = GpsFix(-17.8, 31.05)
        val uploads = mutableListOf<GpsFix>()
        assertTrue(relay.handle(active = true, fix = genuine, ageMillis = 0L, accuracyMeters = 10f) { uploads += it; true })
        now = 10_000L
        assertFalse(
            relay.handle(active = true, fix = GpsFix(0.0, 0.0), ageMillis = 0L, accuracyMeters = 5f, simulated = true) {
                uploads += it
                true
            },
        )
        now = 25_000L
        assertTrue(relay.handle(active = true, fix = genuine, ageMillis = 500L, accuracyMeters = 20f) { uploads += it; true })
        assertEquals(listOf(genuine, genuine), uploads)

        var showing = false
        showing = simulatedFlagAfter(showing, FixVerdict.Simulated)
        showing = simulatedFlagAfter(showing, FixVerdict.Simulated)
        assertTrue(showing)
        assertEquals(LocationNotice.Simulated, classify(uploadFresh = true, simulatedLocation = true))
        assertEquals(LocationNotice.Simulated, classify(uploadFresh = true, simulatedLocation = true))
        showing = simulatedFlagAfter(showing, FixVerdict.Unusable)
        assertTrue(showing)
        showing = simulatedFlagAfter(showing, FixVerdict.Accept)
        assertFalse(showing)
        assertNull(classify(uploadFresh = true, simulatedLocation = false))
        assertEquals(
            "Your location looks simulated. Turn off the mock-location app in Developer options, then try again.",
            SIMULATED_LOCATION_MESSAGE,
        )
    }

    @Test
    fun aMockFixDoesNotBlockPickupOrDeliveryConfirmation() {
        assertEquals(FixVerdict.Simulated, evaluateDispatchFix(simulated = true, ageMillis = 0L, accuracyMeters = 8f))
        assertEquals("COLLECTED", v2TapTarget("RIDER_ASSIGNED"))
        assertEquals("DELIVERED", v2TapTarget("COLLECTED"))
        assertEquals("Confirm pickup", v2ActionLabel("COLLECTED"))
        assertEquals("Mark as delivered", v2ActionLabel("DELIVERED"))
        assertNull(
            blockedDeliveryConfirmationMessage(
                marketplaceParcel = true,
                assignmentsConfirmed = true,
                syncing = false,
                busy = false,
                completed = false,
            ),
        )
    }

    private fun classify(
        showWarning: Boolean = true,
        permissionGranted: Boolean = true,
        providersEnabled: Boolean = true,
        serviceRunning: Boolean = true,
        uploadFresh: Boolean = false,
        sharingRequired: Boolean = true,
        serverReached: Boolean = true,
        failure: LocationUploadFailure = LocationUploadFailure.None,
        sawUnusableFix: Boolean = false,
        nowMillis: Long = 0L,
        acquisitionStartedAtMillis: Long? = null,
        networkDisconnected: Boolean = true,
        serviceStartPending: Boolean = false,
        simulatedLocation: Boolean = false,
    ): LocationNotice? {
        return classifyLocationNotice(
            showWarning = showWarning,
            permissionGranted = permissionGranted,
            providersEnabled = providersEnabled,
            serviceRunning = serviceRunning,
            uploadFresh = uploadFresh,
            sharingRequired = sharingRequired,
            serverReached = serverReached,
            failure = failure,
            sawUnusableFix = sawUnusableFix,
            nowMillis = nowMillis,
            acquisitionStartedAtMillis = acquisitionStartedAtMillis,
            networkDisconnected = networkDisconnected,
            serviceStartPending = serviceStartPending,
            simulatedLocation = simulatedLocation,
        )
    }
}
