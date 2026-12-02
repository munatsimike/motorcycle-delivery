package com.riders.rider.feature.wallet.presentation

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.riders.rider.R
import com.riders.rider.core.design.RidersBottomSheet
import com.riders.rider.core.design.RidersColors
import com.riders.rider.core.design.RidersPrimaryButton
import com.riders.rider.core.design.RidersRadius
import com.riders.rider.core.design.RidersSecondaryButton
import com.riders.rider.core.design.RidersSpacing
import com.riders.rider.core.design.RidersTextField
import com.riders.rider.core.design.RidersType
import com.riders.rider.core.money.moneyLabel
import com.riders.rider.feature.wallet.domain.ECOCASH_CURRENCY
import com.riders.rider.feature.wallet.domain.ECOCASH_QUICK_AMOUNTS_CENTS
import com.riders.rider.feature.wallet.domain.EcocashFormPhase
import com.riders.rider.feature.wallet.domain.EcocashPaymentUi
import com.riders.rider.feature.wallet.domain.EcocashPhase
import com.riders.rider.feature.wallet.domain.EcocashTopUpState
import com.riders.rider.feature.wallet.domain.canContinueEcocash
import com.riders.rider.feature.wallet.domain.continueEcocash
import com.riders.rider.feature.wallet.domain.ecocashAmountLabel
import com.riders.rider.feature.wallet.domain.ecocashDraft
import com.riders.rider.feature.wallet.domain.ecocashIdle
import com.riders.rider.feature.wallet.domain.editCustomAmount
import com.riders.rider.feature.wallet.domain.editEcocashPhone
import com.riders.rider.feature.wallet.domain.returnToEcocashForm
import com.riders.rider.feature.wallet.domain.selectCustomAmount
import com.riders.rider.feature.wallet.domain.selectQuickAmount
import com.riders.rider.feature.wallet.domain.zigTopUpNotice

@Composable
fun EcocashTopUpSheet(
    currency: String,
    usdBalance: String,
    balanceLabel: String,
    onDismiss: () -> Unit,
    onWalletChanged: () -> Unit,
    model: EcocashTopUpViewModel = hiltViewModel(),
) {
    val payment by model.ui.collectAsStateWithLifecycle()
    LaunchedEffect(currency) { model.open(currency) }
    DisposableEffect(Unit) {
        model.watch(true)
        onDispose { model.watch(false) }
    }
    LaunchedEffect(payment.phase) {
        if (payment.phase == EcocashPhase.CREDITED) onWalletChanged()
    }
    var state by rememberSaveable(stateSaver = topUpSaver(balanceLabel)) {
        mutableStateOf(ecocashIdle(balanceLabel))
    }
    val dismiss: () -> Unit = {
        if (state.phase == EcocashFormPhase.REVIEW && payment.phase == EcocashPhase.IDLE) {
            state = returnToEcocashForm(state)
        } else {
            onDismiss()
        }
    }
    RidersBottomSheet(visible = true, onDismiss = dismiss) {
        Column(
            Modifier
                .fillMaxWidth()
                .heightIn(max = 640.dp)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = RidersSpacing.lg)
                .padding(bottom = RidersSpacing.xl),
            verticalArrangement = Arrangement.spacedBy(RidersSpacing.md),
        ) {
            when {
                currency != "USD" -> Text(zigTopUpNotice(usdBalance), style = RidersType.body, color = RidersColors.textSecondary)
                payment.phase == EcocashPhase.IDLE && state.phase == EcocashFormPhase.IDLE -> TopUpForm(
                    state = state,
                    onQuick = { state = selectQuickAmount(state, it) },
                    onCustom = { state = selectCustomAmount(state) },
                    onCustomText = { state = editCustomAmount(state, it) },
                    onPhone = { state = editEcocashPhone(state, it) },
                    onContinue = { state = continueEcocash(state) },
                )
                payment.phase == EcocashPhase.IDLE && state.phase == EcocashFormPhase.REVIEW -> ReviewStep(
                    state = state,
                    onBack = { state = returnToEcocashForm(state) },
                    onConfirm = {
                        val draft = ecocashDraft(state) ?: return@ReviewStep
                        model.confirm(draft)
                    },
                )
                else -> PaymentStep(
                    payment = payment,
                    onCheck = model::check,
                    onRetry = model::retry,
                    onClose = onDismiss,
                    onEdit = {
                        state = returnToEcocashForm(state)
                    },
                )
            }
        }
    }
}

@Composable
private fun TopUpForm(
    state: EcocashTopUpState,
    onQuick: (Long) -> Unit,
    onCustom: () -> Unit,
    onCustomText: (String) -> Unit,
    onPhone: (String) -> Unit,
    onContinue: () -> Unit,
) {
    Text("Top up wallet", style = RidersType.heading, color = RidersColors.text)
    Column(verticalArrangement = Arrangement.spacedBy(RidersSpacing.xs)) {
        Text("Payment method", style = RidersType.caption, color = RidersColors.textSecondary)
        EcoCashLogo()
    }
    Text("Amount", style = RidersType.bodyStrong, color = RidersColors.text)
    AmountChoices(state = state, onQuick = onQuick, onCustom = onCustom)
    if (state.customSelected) {
        RidersTextField(
            label = "Other amount",
            value = state.customText,
            onValueChange = onCustomText,
            placeholder = "0.00",
            error = state.amountError,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
        )
    } else if (state.amountError != null) {
        Text(state.amountError, style = RidersType.caption, color = RidersColors.error)
    }
    RidersTextField(
        label = "EcoCash number",
        value = state.phone,
        onValueChange = onPhone,
        placeholder = "077…",
        error = state.phoneError,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
    )
    RidersPrimaryButton(
        label = "Continue",
        onClick = onContinue,
        enabled = canContinueEcocash(state),
        modifier = Modifier
            .fillMaxWidth()
            .semantics { contentDescription = "Continue to review the top-up" },
    )
}

@Composable
private fun AmountChoices(
    state: EcocashTopUpState,
    onQuick: (Long) -> Unit,
    onCustom: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(RidersSpacing.sm)) {
        ECOCASH_QUICK_AMOUNTS_CENTS.chunked(3).forEach { row ->
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(RidersSpacing.sm),
            ) {
                row.forEach { cents ->
                    AmountChip(
                        label = ecocashAmountLabel(cents),
                        selected = !state.customSelected && state.quickCents == cents,
                        onClick = { onQuick(cents) },
                        modifier = Modifier.weight(1f),
                    )
                }
                repeat(3 - row.size) {
                    Spacer(Modifier.weight(1f))
                }
            }
        }
        AmountChip(
            label = "Other",
            selected = state.customSelected,
            onClick = onCustom,
            modifier = Modifier.fillMaxWidth(),
            labelColor = RidersColors.primary,
            borderColor = RidersColors.primary.copy(alpha = 0.35f),
        )
    }
}

@Composable
private fun AmountChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    labelColor: Color? = null,
    borderColor: Color? = null,
) {
    val shape = RoundedCornerShape(RidersRadius.md)
    Text(
        label,
        style = RidersType.bodyStrong,
        color = labelColor ?: if (selected) RidersColors.primaryDark else RidersColors.text,
        textAlign = TextAlign.Center,
        modifier = modifier
            .clip(shape)
            .background(if (selected) RidersColors.primaryLight else Color.Transparent)
            .border(1.dp, borderColor ?: if (selected) RidersColors.primary else RidersColors.border, shape)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(vertical = RidersSpacing.md)
            .semantics { contentDescription = if (label == "Other") "Other amount" else label },
    )
}

@Composable
private fun ReviewStep(
    state: EcocashTopUpState,
    onBack: () -> Unit,
    onConfirm: () -> Unit,
) {
    val cents = state.amountCents
    val msisdn = state.msisdn
    Text("Review top-up", style = RidersType.heading, color = RidersColors.text)
    if (cents != null) DetailLine("Amount", ecocashAmountLabel(cents))
    if (msisdn != null) DetailLine("EcoCash number", com.riders.rider.feature.wallet.domain.maskEcocashNumber(msisdn))
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text("Payment method", style = RidersType.caption, color = RidersColors.textSecondary)
        EcoCashLogo()
    }
    Text(
        "Approving the phone prompt does not add the money. The wallet updates only after the payment is credited.",
        style = RidersType.body,
        color = RidersColors.textSecondary,
    )
    RidersPrimaryButton(label = "Confirm top-up", onClick = onConfirm, modifier = Modifier.fillMaxWidth())
    RidersSecondaryButton(label = "Back", onClick = onBack, modifier = Modifier.fillMaxWidth())
}

@Composable
private fun PaymentStep(
    payment: EcocashPaymentUi,
    onCheck: () -> Unit,
    onRetry: () -> Unit,
    onClose: () -> Unit,
    onEdit: () -> Unit,
) {
    val title = when (payment.phase) {
        EcocashPhase.CREDITED -> "Payment credited"
        EcocashPhase.AWAITING_CREDIT -> "Waiting for wallet credit"
        EcocashPhase.FAILED -> "Payment failed"
        EcocashPhase.CONFLICT -> "Payment needs support"
        EcocashPhase.RECOVERY -> "Payment needs another check"
        EcocashPhase.BLOCKED -> "Top-up unavailable"
        EcocashPhase.RESUME -> "Saved top-up"
        else -> "Waiting for EcoCash"
    }
    Text(title, style = RidersType.heading, color = RidersColors.text)
    payment.amount?.let { DetailLine("Amount", moneyLabel(ECOCASH_CURRENCY, it)) }
    payment.maskedPhone?.let { DetailLine("EcoCash number", it) }
    payment.referenceCode?.let { DetailLine("Reference", it) }
    if (payment.message.isNotBlank()) {
        Text(payment.message, style = RidersType.body, color = RidersColors.textSecondary)
    }
    if (payment.manualCheck) {
        RidersPrimaryButton(
            label = if (payment.phase == EcocashPhase.RESUME) "Confirm top-up" else "Check status",
            onClick = onCheck,
            enabled = !payment.busy,
            modifier = Modifier.fillMaxWidth(),
        )
    }
    if (payment.canRetry) {
        RidersSecondaryButton(
            label = "Send the same request",
            onClick = onRetry,
            enabled = !payment.busy,
            modifier = Modifier.fillMaxWidth(),
        )
    }
    if (payment.phase == EcocashPhase.BLOCKED || payment.phase == EcocashPhase.FAILED) {
        RidersSecondaryButton(label = "Back to form", onClick = onEdit, modifier = Modifier.fillMaxWidth())
    }
    RidersSecondaryButton(label = "Back to wallet", onClick = onClose, modifier = Modifier.fillMaxWidth())
}

@Composable
private fun EcoCashLogo() {
    Image(
        painter = painterResource(R.drawable.ecocash),
        contentDescription = "Payment method EcoCash",
        modifier = Modifier
            .width(108.dp)
            .height(32.dp),
        alignment = Alignment.CenterStart,
        contentScale = ContentScale.Fit,
    )
}

@Composable
private fun DetailLine(label: String, value: String) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(label, style = RidersType.caption, color = RidersColors.textSecondary)
        Text(value, style = RidersType.bodyStrong, color = RidersColors.text)
    }
}

private fun topUpSaver(balance: String) = listSaver<EcocashTopUpState, String>(
    save = {
        listOf(
            it.phase.name,
            it.quickCents?.toString().orEmpty(),
            if (it.customSelected) "1" else "0",
            it.customText,
            it.phone,
            if (it.amountTouched) "1" else "0",
            if (it.phoneTouched) "1" else "0",
        )
    },
    restore = { saved ->
        val quick = saved[1].toLongOrNull()
        var restored = ecocashIdle(balance).copy(
            phase = runCatching { EcocashFormPhase.valueOf(saved[0]) }.getOrDefault(EcocashFormPhase.IDLE),
            quickCents = quick,
            customSelected = saved[2] == "1",
            customText = saved[3],
            phone = saved[4],
            amountTouched = saved[5] == "1",
            phoneTouched = saved[6] == "1",
        )
        restored = if (restored.customSelected) {
            editCustomAmount(restored.copy(phase = EcocashFormPhase.IDLE), restored.customText)
                .copy(phase = restored.phase, amountTouched = restored.amountTouched, phoneTouched = restored.phoneTouched)
        } else if (quick != null) {
            selectQuickAmount(restored.copy(phase = EcocashFormPhase.IDLE), quick)
                .copy(phase = restored.phase)
        } else {
            restored
        }
        if (restored.phase == EcocashFormPhase.IDLE || restored.phone.isBlank()) {
            restored.copy(msisdn = null)
        } else {
            val msisdn = runCatching { com.riders.rider.feature.wallet.domain.normalizeEcocashMsisdn(restored.phone) }.getOrNull()
            if (msisdn == null || restored.amountCents == null) {
                restored.copy(phase = EcocashFormPhase.IDLE, msisdn = null)
            } else {
                restored.copy(msisdn = msisdn)
            }
        }
    },
)
