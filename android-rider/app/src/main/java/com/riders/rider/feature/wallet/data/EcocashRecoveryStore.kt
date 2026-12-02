package com.riders.rider.feature.wallet.data

import android.content.Context
import com.riders.rider.core.session.PrivateRetryFile
import com.riders.rider.core.session.SessionStore
import com.riders.rider.feature.wallet.domain.EcocashRecoveryStore
import com.riders.rider.feature.wallet.domain.StoredEcocashAttempt
import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

private val RecoveryJson = Json { ignoreUnknownKeys = true }

@Serializable
private data class RecoveryFile(
    val accountId: String,
    val idempotencyKey: String,
    val amount: String,
    val currency: String,
    val endUserId: String,
    val paymentId: String? = null,
    val referenceCode: String? = null,
    val serverStatus: String? = null,
    val startedAtMs: Long,
    val dispatched: Boolean = false,
)

@Singleton
class PrivateEcocashRecoveryStore @Inject constructor(
    @ApplicationContext context: Context,
    sessions: SessionStore,
) : EcocashRecoveryStore {
    private val storage = PrivateRetryFile(context, "rider_ecocash_recovery", sessions)
    private val mutex = Mutex()

    override suspend fun currentAccount(): String? = mutex.withLock {
        withContext(Dispatchers.IO) { runCatching { storage.owner().key }.getOrNull() }
    }

    override suspend fun read(): StoredEcocashAttempt? = mutex.withLock {
        withContext(Dispatchers.IO) {
            val owner = runCatching { storage.owner() }.getOrNull() ?: return@withContext null
            val raw = runCatching { storage.read(owner, null) }.getOrNull() ?: return@withContext null
            val file = runCatching { RecoveryJson.decodeFromString(RecoveryFile.serializer(), raw) }.getOrNull() ?: return@withContext null
            if (file.accountId != owner.key) return@withContext null
            file.toRecord()
        }
    }

    override suspend fun save(record: StoredEcocashAttempt) {
        mutex.withLock {
            withContext(Dispatchers.IO) {
                val owner = storage.owner()
                if (record.accountId != owner.key) throw java.io.IOException("Session changed")
                storage.write(owner, RecoveryJson.encodeToString(RecoveryFile.serializer(), record.toFile()))
            }
        }
    }

    override suspend fun discardCurrent() {
        mutex.withLock {
            withContext(Dispatchers.IO) {
                val owner = runCatching { storage.owner() }.getOrNull() ?: return@withContext
                storage.write(owner, null)
            }
        }
    }
}

private fun RecoveryFile.toRecord(): StoredEcocashAttempt = StoredEcocashAttempt(
    accountId = accountId,
    idempotencyKey = idempotencyKey,
    amount = amount,
    currency = currency,
    endUserId = endUserId,
    paymentId = paymentId,
    referenceCode = referenceCode,
    serverStatus = serverStatus,
    startedAtMs = startedAtMs,
    dispatched = dispatched,
)

private fun StoredEcocashAttempt.toFile(): RecoveryFile = RecoveryFile(
    accountId = accountId,
    idempotencyKey = idempotencyKey,
    amount = amount,
    currency = currency,
    endUserId = endUserId,
    paymentId = paymentId,
    referenceCode = referenceCode,
    serverStatus = serverStatus,
    startedAtMs = startedAtMs,
    dispatched = dispatched,
)

@Module
@InstallIn(SingletonComponent::class)
abstract class EcocashRecoveryModule {
    @Binds
    abstract fun bindRecoveryStore(store: PrivateEcocashRecoveryStore): EcocashRecoveryStore
}
