package com.riders.rider.feature.delivery.data

import com.riders.rider.core.network.StopConfirmationEligibility
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

data class ConfirmationEligibility(
    val assignmentId: String,
    val pickupConfirmationEligible: Boolean = false,
    val dropoffConfirmationEligible: Boolean = false,
)

/** Last server-verified confirmation flags. Live GPS arrival is stored separately. */
@Singleton
class ConfirmationEligibilityStore @Inject constructor() {
    private val state = MutableStateFlow<Map<String, ConfirmationEligibility>>(emptyMap())
    val flags: StateFlow<Map<String, ConfirmationEligibility>> = state.asStateFlow()

    fun replaceAll(entries: List<ConfirmationEligibility>) {
        state.value = entries.associateBy { it.assignmentId }
    }

    fun apply(entries: List<StopConfirmationEligibility>) {
        if (entries.isEmpty()) return
        state.update { current ->
            current + entries.associate { row ->
                row.assignmentId to ConfirmationEligibility(
                    assignmentId = row.assignmentId,
                    pickupConfirmationEligible = row.pickupConfirmationEligible,
                    dropoffConfirmationEligible = row.dropoffConfirmationEligible,
                )
            }
        }
    }

    fun apply(assignmentId: String, pickup: Boolean, dropoff: Boolean) {
        if (assignmentId.isBlank()) return
        state.update {
            it + (assignmentId to ConfirmationEligibility(assignmentId, pickup, dropoff))
        }
    }

    fun forAssignment(assignmentId: String): ConfirmationEligibility? = state.value[assignmentId]

    fun clear() {
        state.value = emptyMap()
    }
}
