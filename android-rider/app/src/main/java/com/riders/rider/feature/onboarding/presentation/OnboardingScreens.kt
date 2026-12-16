package com.riders.rider.feature.onboarding.presentation

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import com.riders.rider.feature.profile.domain.riderAvatarPalette
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import com.riders.rider.R
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.riders.rider.core.design.RiderTheme
import com.riders.rider.core.design.LocalRidersToast
import com.riders.rider.core.design.RidersCard
import com.riders.rider.core.design.RidersDialog
import com.riders.rider.core.design.RidersDialogActions
import com.riders.rider.core.design.RidersDialogBody
import com.riders.rider.core.design.RidersDialogTextButton
import com.riders.rider.core.design.RidersDialogTitle
import com.riders.rider.core.design.RidersDialogTone
import com.riders.rider.core.design.RidersColors
import com.riders.rider.core.design.RidersCenteredContent
import com.riders.rider.core.design.RidersFailureNotice
import com.riders.rider.core.design.RidersTransientNotice
import com.riders.rider.core.design.RidersInlineAction
import com.riders.rider.core.design.RidersLoadingState
import com.riders.rider.core.design.RidersMotion
import com.riders.rider.core.design.rememberRidersMotion
import com.riders.rider.core.design.RidersButtonTone
import com.riders.rider.core.design.RidersPrimaryButton
import com.riders.rider.core.design.RidersPullRefresh
import com.riders.rider.core.design.RidersRadius
import com.riders.rider.core.design.RidersSecondaryButton
import com.riders.rider.core.design.RidersSpacing
import com.riders.rider.core.design.RidersTextField
import com.riders.rider.core.design.RidersType
import com.riders.rider.core.text.motorcycleName
import com.riders.rider.feature.onboarding.domain.ApplicationCheck
import com.riders.rider.feature.onboarding.domain.LICENCE_IMAGE_MAX_BYTES
import com.riders.rider.feature.onboarding.domain.MotorcycleDetails
import com.riders.rider.feature.onboarding.domain.OnboardingStep
import com.riders.rider.feature.onboarding.domain.accountApplicationCheck
import com.riders.rider.feature.onboarding.domain.applicationCheckLabel
import com.riders.rider.feature.onboarding.domain.applicationProgressMessage
import com.riders.rider.feature.onboarding.domain.canEditMotorcycle
import com.riders.rider.feature.onboarding.domain.canReplaceLicence
import com.riders.rider.feature.onboarding.domain.canSelectMotorcycle
import com.riders.rider.feature.onboarding.domain.licenceApplicationCheck
import com.riders.rider.feature.onboarding.domain.motorbikeApplicationCheck
import com.riders.rider.feature.onboarding.domain.motorbikeRemovalMessage
import com.riders.rider.feature.onboarding.domain.removingLastApprovedMotorbike
import com.riders.rider.feature.onboarding.domain.motorcycleStatusTitle
import com.riders.rider.feature.onboarding.domain.previousOnboardingStep
import com.riders.rider.core.io.readAtMost
import java.io.InputStream

@Composable
fun OnboardingScreen(
    onFinished: () -> Unit,
    focused: Boolean = false,
    model: OnboardingViewModel = hiltViewModel(),
) {
    val ui by model.ui.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val picker = rememberLauncherForActivityResult(PickVisualMedia()) { uri ->
        if (uri == null) {
            return@rememberLauncherForActivityResult
        }
        val bytes = readLicence(context.contentResolver, uri)
        if (bytes == null) {
            model.permissionDenied()
        } else {
            model.selectLicence(bytes)
        }
    }
    val showToast = LocalRidersToast.current
    LaunchedEffect(model) {
        model.successToasts.collect { event -> showToast(event) }
    }
    LaunchedEffect(Unit) { model.refresh() }
    LaunchedEffect(ui.step, ui.loading, ui.syncing, ui.addingMotorcycle, ui.editingId, ui.motorcycles) {
        if (focused || ui.loading || ui.syncing || ui.onboarding == null) {
            return@LaunchedEffect
        }
        if (ui.step != OnboardingStep.Motorcycle || ui.addingMotorcycle || ui.editingId != null) {
            return@LaunchedEffect
        }
        val existing = ui.motorcycles.firstOrNull { it.isActive } ?: ui.motorcycles.firstOrNull()
        if (existing != null) {
            model.editMotorcycle(existing)
        } else {
            model.beginAddMotorcycle()
        }
    }
    val motorcycleForm = ui.onboarding != null && ui.step == OnboardingStep.Motorcycle && (
        !focused || ui.editingId != null || ui.addingMotorcycle
        )
    val showBackHeader = ui.onboarding != null && !(motorcycleForm && focused)
    val contentScroll = rememberScrollState()
    LaunchedEffect(focused, motorcycleForm) {
        if (focused && motorcycleForm) contentScroll.scrollTo(0)
    }
    RiderTheme {
        Column(
            Modifier
                .fillMaxSize()
                .background(RidersColors.background)
                .statusBarsPadding(),
        ) {
        if (showBackHeader) {
            val leave = focused || ui.step == OnboardingStep.Profile
            val profileMotorbike = focused && ui.step == OnboardingStep.Motorcycle
            val headerLabel = when {
                profileMotorbike -> ""
                !focused && ui.step == OnboardingStep.Status -> "Application status"
                else -> backStepLabel(ui.step, focused)
            }
            OnboardingBackHeader(
                label = headerLabel,
                showDivider = !profileMotorbike,
                onClick = if (leave) onFinished else model::back,
            )
        }
        RidersPullRefresh(
            refreshing = ui.refreshing,
            onRefresh = { model.refresh(fromUser = true) },
            modifier = Modifier
                .weight(1f)
                .navigationBarsPadding()
                .imePadding(),
        ) {
        if (ui.onboarding == null) {
            Column(
                Modifier
                    .fillMaxSize()
                    .padding(horizontal = RidersSpacing.lg, vertical = RidersSpacing.lg),
                verticalArrangement = Arrangement.spacedBy(RidersSpacing.lg),
            ) {
                if (!focused) {
                    OnboardingProgress(ui.step)
                }
                RidersCenteredContent(Modifier.fillMaxWidth().weight(1f)) {
                    if (ui.loading) {
                        RidersLoadingState("Loading your account")
                    } else {
                        RidersFailureNotice(
                            message = ui.error ?: "Your account could not be loaded. Check your connection and try again.",
                            title = "Account unavailable",
                            onRetry = { model.refresh() },
                        )
                    }
                }
            }
        } else Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(contentScroll)
                .padding(horizontal = RidersSpacing.lg, vertical = RidersSpacing.lg),
            verticalArrangement = Arrangement.spacedBy(RidersSpacing.lg),
        ) {
            if (!focused) {
                OnboardingProgress(ui.step)
            }
            when (ui.step) {
                        OnboardingStep.Profile -> ProfileStep(ui)
                        OnboardingStep.Licence -> LicenceStep(
                            ui,
                            onPick = { picker.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly)) },
                        )
                        OnboardingStep.Motorcycle -> MotorcycleStep(
                            ui = ui,
                            registration = !focused,
                            onDraft = model::updateDraft,
                            onAdd = model::beginAddMotorcycle,
                            onSave = model::saveMotorcycle,
                            onContinue = model::continueStep,
                            onCancel = model::cancelMotorcycleEdit,
                            onEdit = model::editMotorcycle,
                            onSelect = model::selectMotorcycle,
                            onRemove = model::removeMotorcycle,
                        )
                        OnboardingStep.Status -> StatusStep(ui, onHome = onFinished)
                    }
                    if (ui.error != null) {
                        if (ui.error in setOf(
                            "Enter a registration number", "Enter a make", "Enter a model", "Enter a colour",
                            "Choose a licence image", "Licence image is too large",
                            "Licence image must be a JPEG, PNG, or WebP file",
                            "Photo access was denied. Allow photos and try again.",
                            "A verified licence cannot be replaced yet",
                            "Upload your driving licence to continue.", "Add your motorbike to continue.",
                        )) {
                            RidersFailureNotice(message = ui.error.orEmpty(), onRetry = { model.refresh() })
                        } else {
                            RidersTransientNotice(ui.error, passive = true)
                        }
                    }
                    if (!focused && !motorcycleForm && ui.step != OnboardingStep.Status) {
                        val licenceUploaded = ui.licence != null || ui.onboarding?.licenceVerificationStatus == "VERIFIED"
                        RidersPrimaryButton(
                            label = "Continue",
                            onClick = model::continueStep,
                            enabled = !ui.savingMotorcycle && !ui.uploading && (ui.step != OnboardingStep.Licence || licenceUploaded),
                            loading = ui.savingMotorcycle,
                            loadingLabel = "Saving",
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
        }
        }
    }
    }
}

@Composable
private fun OnboardingBackHeader(label: String, onClick: () -> Unit, showDivider: Boolean = true) {
    Column(Modifier.fillMaxWidth().background(RidersColors.background)) {
        Row(
            Modifier
                .fillMaxWidth()
                .height(56.dp)
                .clickable(role = Role.Button, onClick = onClick)
                .padding(end = RidersSpacing.lg),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                painter = painterResource(R.drawable.ic_chevron_left),
                contentDescription = "Back",
                modifier = Modifier.size(48.dp).padding(12.dp),
                tint = RidersColors.text,
            )
            if (label.isNotBlank()) {
                Text(
                    label,
                    style = RidersType.heading.copy(fontWeight = FontWeight.SemiBold),
                    color = RidersColors.text,
                )
            }
        }
        if (showDivider) {
            Box(Modifier.fillMaxWidth().height(1.dp).background(RidersColors.border))
        }
    }
}

private fun backStepLabel(step: OnboardingStep, focused: Boolean): String {
    if (focused) {
        return "Your profile"
    }
    return when (previousOnboardingStep(step)) {
        null -> "Home"
        OnboardingStep.Profile -> "Your profile"
        OnboardingStep.Licence -> "Driving licence"
        OnboardingStep.Motorcycle -> "Motorbike"
        OnboardingStep.Status -> "Approval status"
    }
}

@Composable
private fun StepHeading(title: String, subtitle: String) {
    Column(verticalArrangement = Arrangement.spacedBy(RidersSpacing.xs)) {
        Text(title, style = RidersType.title, color = RidersColors.text)
        Text(subtitle, style = RidersType.body, color = RidersColors.textSecondary)
    }
}

@Composable
private fun IconTile(icon: Int, tint: Color, fill: Color) {
    Box(
        Modifier
            .size(40.dp)
            .clip(RoundedCornerShape(RidersRadius.md))
            .background(fill),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            painter = painterResource(icon),
            contentDescription = null,
            tint = tint,
            modifier = Modifier.size(22.dp),
        )
    }
}

@Composable
private fun StatusLine(
    icon: Int,
    label: String,
    value: String,
    check: ApplicationCheck,
) {
    Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(RidersSpacing.md),
    ) {
        Icon(
            painter = painterResource(icon),
            contentDescription = null,
            tint = RidersColors.text,
            modifier = Modifier.size(22.dp),
        )
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RidersSpacing.xs)) {
            Text(label, style = RidersType.caption, color = RidersColors.textSecondary)
            Text(value, style = RidersType.bodyStrong, color = applicationStatusColor(check))
        }
    }
}

private fun applicationStatusColor(check: ApplicationCheck): Color = when (check) {
    ApplicationCheck.Approved -> RidersColors.primary
    ApplicationCheck.Rejected -> RidersColors.error
    ApplicationCheck.PendingReview -> Color(0xFF94652F)
    else -> RidersColors.text
}

@Composable
private fun OnboardingProgress(step: OnboardingStep) {
    val total = OnboardingStep.entries.size
    Column(verticalArrangement = Arrangement.spacedBy(RidersSpacing.sm)) {
        Text(
            buildAnnotatedString {
                withStyle(SpanStyle(color = RidersColors.primary, fontWeight = FontWeight.Bold)) {
                    append("Step ${step.ordinal + 1}")
                }
                withStyle(SpanStyle(color = RidersColors.textSecondary)) {
                    append(" of $total")
                }
            },
            style = RidersType.caption,
        )
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(RidersSpacing.sm),
        ) {
            repeat(total) { index ->
                Box(
                    Modifier
                        .weight(1f)
                        .height(4.dp)
                        .clip(RoundedCornerShape(RidersRadius.pill))
                        .background(if (index <= step.ordinal) RidersColors.primary else Color(0xFFE4E6E5)),
                )
            }
        }
    }
}

@Composable
private fun ProfileStep(ui: OnboardingUi) {
    if (ui.onboarding == null) {
        return
    }
    val name = ui.fullName.ifBlank { "Name on your account" }
    val palette = riderAvatarPalette(ui.accountId)
    StepHeading(
        title = "Your profile",
        subtitle = "Review your profile details before continuing.",
    )
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(RidersRadius.xl))
            .background(RidersColors.background)
            .border(1.dp, RidersColors.border, RoundedCornerShape(RidersRadius.xl))
            .padding(RidersSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(RidersSpacing.md),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(RidersSpacing.md),
        ) {
            Box(
                Modifier
                    .size(48.dp)
                    .clip(CircleShape)
                    .background(Color(palette.background)),
                contentAlignment = Alignment.Center,
            ) {
                Text(profileInitials(name), style = RidersType.bodyStrong, color = Color(palette.foreground))
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RidersSpacing.xs)) {
                Text("Full name", style = RidersType.caption, color = RidersColors.textSecondary)
                Text(name, style = RidersType.bodyStrong, color = RidersColors.text)
            }
        }
        if (ui.phone.isNotBlank()) {
            Box(Modifier.fillMaxWidth().height(1.dp).background(RidersColors.border))
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(RidersSpacing.md),
            ) {
                Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
                    Icon(
                        painter = painterResource(R.drawable.ic_phone_outline),
                        contentDescription = null,
                        tint = RidersColors.text,
                        modifier = Modifier.size(26.dp),
                    )
                }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RidersSpacing.xs)) {
                    Text("Phone number", style = RidersType.caption, color = RidersColors.textSecondary)
                    Text(ui.phone, style = RidersType.bodyStrong, color = RidersColors.text)
                }
                Row(
                    Modifier
                        .clip(RoundedCornerShape(RidersRadius.pill))
                        .background(RidersColors.primaryLight)
                        .padding(horizontal = RidersSpacing.sm, vertical = RidersSpacing.xs),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(RidersSpacing.xs),
                ) {
                    Icon(
                        painter = painterResource(R.drawable.ic_check),
                        contentDescription = null,
                        tint = RidersColors.primary,
                        modifier = Modifier.size(14.dp),
                    )
                    Text("Verified", style = RidersType.captionStrong, color = RidersColors.primary)
                }
            }
        }
    }
}

private fun profileInitials(name: String): String {
    val parts = name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
    val letters = when {
        parts.isEmpty() -> ""
        parts.size == 1 -> parts[0].take(1)
        else -> parts.first().take(1) + parts.last().take(1)
    }
    return letters.uppercase()
}

@Composable
private fun LicenceStep(ui: OnboardingUi, onPick: () -> Unit) {
    val onboarding = ui.onboarding ?: return
    val replace = canReplaceLicence(onboarding.licenceVerificationStatus)
    val licence = ui.licence
    val loaded = licence != null && !ui.uploading
    val rejected = licence?.reviewStatus == "REJECTED"
    StepHeading(
        title = "Driving licence",
        subtitle = "Choose a clear photo of your driving licence.",
    )
    if (onboarding.rejectionReason != null) {
        Text(onboarding.rejectionReason, style = RidersType.caption, color = RidersColors.error)
    }
    RidersCard(
        prominent = true,
        onClick = if (replace && !ui.uploading) onPick else null,
        containerColor = when {
            !loaded -> RidersColors.background
            rejected -> RidersColors.dangerSurface
            else -> RidersColors.primaryLight
        },
        borderColor = when {
            !loaded -> RidersColors.border
            rejected -> RidersColors.error
            else -> RidersColors.primary
        },
    ) {
        Column(
            Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(RidersSpacing.sm),
        ) {
            if (licence != null) {
                LicenceStatusBadge(licence.reviewStatus, licenceReviewLabel(licence.reviewStatus))
            }
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(RidersSpacing.md),
            ) {
                if (loaded && !rejected) {
                    IconTile(R.drawable.ic_check, RidersColors.primaryDark, RidersColors.background)
                } else {
                    IconTile(R.drawable.ic_card, Color(0xFF3D5A80), Color(0xFFEEF2F6))
                }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RidersSpacing.xs)) {
                    Text("Driving licence", style = RidersType.caption, color = RidersColors.textSecondary)
                    Text(
                        when {
                            ui.uploading -> "Uploading ${ui.uploadPercent ?: 0}%"
                            loaded -> "Licence loaded"
                            else -> "Tap to upload licence"
                        },
                        style = RidersType.bodyStrong,
                        color = if (loaded && !rejected) RidersColors.primaryDark else RidersColors.text,
                    )
                }
            }
            if (loaded && replace) {
                Text(
                    "Tap to replace",
                    style = RidersType.small,
                    color = RidersColors.textSecondary,
                )
            }
        }
    }
    if (!replace) {
        Text("A verified licence cannot be replaced yet.", style = RidersType.body, color = RidersColors.textSecondary)
    }
}

@Composable
private fun LicenceStatusBadge(status: String, label: String) {
    val tint = when {
        status == "VERIFIED" -> RidersColors.primary
        status == "REJECTED" -> RidersColors.error
        else -> Color(0xFFB86E00)
    }
    val fill = when {
        status == "VERIFIED" -> RidersColors.primaryLight
        status == "REJECTED" -> RidersColors.dangerSurface
        else -> Color(0xFFFFF4E5)
    }
    Row(
        Modifier
            .clip(RoundedCornerShape(RidersRadius.pill))
            .background(fill)
            .padding(horizontal = RidersSpacing.md, vertical = RidersSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(RidersSpacing.sm),
    ) {
        Icon(
            painter = painterResource(
                when {
                    status == "VERIFIED" -> R.drawable.ic_check
                    status == "REJECTED" -> R.drawable.ic_info
                    else -> R.drawable.ic_clock
                },
            ),
            contentDescription = null,
            tint = tint,
            modifier = Modifier.size(18.dp),
        )
        Text(label, style = RidersType.captionStrong, color = tint)
    }
}

private fun licenceReviewLabel(status: String): String = when (status) {
    "VERIFIED" -> "Verified"
    "REJECTED" -> "Rejected"
    else -> "Pending review"
}

@Composable
private fun MotorcycleStep(
    ui: OnboardingUi,
    registration: Boolean,
    onDraft: (com.riders.rider.feature.onboarding.domain.MotorcycleDraft) -> Unit,
    onAdd: () -> Unit,
    onSave: () -> Unit,
    onContinue: () -> Unit,
    onCancel: () -> Unit,
    onEdit: (MotorcycleDetails) -> Unit,
    onSelect: (String) -> Unit,
    onRemove: (String) -> Unit,
) {
    var pendingRemoval by remember { mutableStateOf<MotorcycleDetails?>(null) }
    var pendingSwitchId by remember { mutableStateOf<String?>(null) }
    val needsChoice = !registration &&
        ui.motorcycles.count { it.verificationStatus == "VERIFIED" } >= 2 &&
        ui.motorcycles.none { it.isActive }
    val choiceKey = ui.motorcycles.joinToString { "${it.id}:${it.isActive}:${it.verificationStatus}" }
    var showChoice by remember(choiceKey) { mutableStateOf(needsChoice) }
    val editing = ui.editingId != null
    val showForm = registration || editing || ui.addingMotorcycle
    val switchTarget = ui.motorcycles.firstOrNull { it.id == pendingSwitchId }
        ?.takeIf { canSelectMotorcycle(it.verificationStatus, it.isActive) }
    LaunchedEffect(pendingSwitchId, switchTarget, showForm) {
        if (pendingSwitchId != null && (switchTarget == null || showForm)) {
            pendingSwitchId = null
        }
    }
    StepHeading(
        title = when {
            editing -> "Edit motorbike"
            showForm -> "Add motorbike"
            else -> "Motorbikes"
        },
        subtitle = if (showForm) {
            "Enter the details from your registration book."
        } else {
            "Manage your registered motorbikes."
        },
    )
    if (!showForm) {
        ui.motorcycles.forEach { motorcycle ->
            val selected = motorcycle.isActive
            val selectable = canSelectMotorcycle(motorcycle.verificationStatus, motorcycle.isActive)
            val editable = canEditMotorcycle(motorcycle.verificationStatus)
            MotorcycleChoice(
                motorcycle = motorcycle,
                selected = selected,
                enabled = !ui.savingMotorcycle && (selectable || editable),
                onClick = {
                    when {
                        selectable -> pendingSwitchId = motorcycle.id
                        editable -> onEdit(motorcycle)
                    }
                },
                onRemove = { pendingRemoval = motorcycle },
                removeEnabled = !ui.savingMotorcycle,
            )
        }
    }
    val pending = pendingRemoval
    val lastApproved = pending?.let { target ->
        removingLastApprovedMotorbike(
            target.verificationStatus,
            ui.motorcycles.filter { it.id != target.id }.map { it.verificationStatus },
        )
    } == true
    RidersDialog(
        visible = pending != null,
        onDismiss = { if (!ui.savingMotorcycle) pendingRemoval = null },
    ) {
        RidersDialogTitle("Remove motorbike")
        RidersDialogBody(motorbikeRemovalMessage(pending?.registrationNumber.orEmpty(), lastApproved))
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(RidersSpacing.md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RidersSecondaryButton(
                label = "Cancel",
                onClick = { pendingRemoval = null },
                enabled = !ui.savingMotorcycle,
                bordered = false,
                containerColor = Color(0xFFF1F3F4),
                contentColor = Color(0xFF374151),
                regular = true,
                compact = true,
                modifier = Modifier.weight(1f).height(44.dp),
            )
            RidersSecondaryButton(
                label = "Remove",
                onClick = {
                    val target = pending ?: return@RidersSecondaryButton
                    pendingRemoval = null
                    onRemove(target.id)
                },
                enabled = !ui.savingMotorcycle && pending != null,
                loading = ui.savingMotorcycle,
                bordered = false,
                containerColor = Color(0xFFB42318),
                contentColor = RidersColors.textInverse,
                regular = true,
                compact = true,
                modifier = Modifier.weight(1f).height(44.dp),
            )
        }
    }
    RidersDialog(
        visible = switchTarget != null && !showForm && pendingRemoval == null,
        onDismiss = { if (!ui.savingMotorcycle) pendingSwitchId = null },
    ) {
        RidersDialogTitle("Switch motorbike?")
        RidersDialogBody("Do you want to make ${switchTarget?.registrationNumber.orEmpty()} your active motorbike?")
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(RidersSpacing.md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RidersSecondaryButton(
                label = "Cancel",
                onClick = { pendingSwitchId = null },
                enabled = !ui.savingMotorcycle,
                bordered = false,
                containerColor = Color(0xFFF1F3F4),
                contentColor = Color(0xFF374151),
                regular = true,
                compact = true,
                modifier = Modifier.weight(1f).height(44.dp),
            )
            RidersSecondaryButton(
                label = "Switch",
                onClick = {
                    val target = switchTarget ?: return@RidersSecondaryButton
                    if (ui.savingMotorcycle || pendingSwitchId != target.id) return@RidersSecondaryButton
                    pendingSwitchId = null
                    onSelect(target.id)
                },
                enabled = !ui.savingMotorcycle && switchTarget != null,
                bordered = false,
                containerColor = RidersColors.primary,
                contentColor = RidersColors.textInverse,
                regular = true,
                compact = true,
                modifier = Modifier.weight(1f).height(44.dp),
            )
        }
    }
    RidersDialog(
        visible = pendingRemoval == null && pendingSwitchId == null && showChoice && needsChoice,
        onDismiss = { showChoice = false },
    ) {
        RidersDialogTitle("Choose an active motorbike")
        RidersDialogBody("Select which motorbike becomes active. You stay offline until you choose.")
        RidersDialogActions {
            RidersDialogTextButton(
                label = "OK",
                tone = RidersDialogTone.Primary,
                onClick = { showChoice = false },
            )
        }
    }
    val motion = rememberRidersMotion()
    val appearMs = motion.duration(RidersMotion.DELIVERY_MS)
    val hideMs = motion.duration(RidersMotion.CONFIRM_MS)
    val formEnter = fadeIn(tween(appearMs, easing = FastOutSlowInEasing)) +
        expandVertically(tween(appearMs, easing = FastOutSlowInEasing), expandFrom = Alignment.Top) +
        scaleIn(tween(appearMs, easing = FastOutSlowInEasing), initialScale = 0.96f)
    val formExit = fadeOut(tween(hideMs)) +
        shrinkVertically(tween(hideMs), shrinkTowards = Alignment.Top) +
        scaleOut(tween(hideMs), targetScale = 0.96f)
    AnimatedVisibility(
        visible = !showForm,
        enter = formEnter,
        exit = fadeOut(tween(hideMs)) + shrinkVertically(tween(hideMs), shrinkTowards = Alignment.Top),
    ) {
        if (!registration) {
            RidersInlineAction(
                label = "Add motorbike",
                onClick = onAdd,
                modifier = Modifier
                    .fillMaxWidth()
                    .defaultMinSize(minHeight = 56.dp),
            )
        } else if (ui.motorcycles.isNotEmpty()) {
            RidersSecondaryButton(
                label = "Add motorbike",
                onClick = onAdd,
                icon = R.drawable.ic_plus,
                bordered = false,
                containerColor = RidersColors.background,
                modifier = Modifier.fillMaxWidth(),
            )
        } else {
            RidersPrimaryButton(
                label = "Add motorbike",
                onClick = onAdd,
                icon = R.drawable.ic_plus,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
    AnimatedVisibility(
        visible = showForm,
        enter = formEnter,
        exit = formExit,
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(RidersSpacing.lg)) {
        RidersCard(modifier = Modifier.fillMaxWidth(), prominent = true) {
            RidersTextField(
                label = "Registration number",
                value = ui.draft.registrationNumber,
                onValueChange = { onDraft(ui.draft.copy(registrationNumber = it)) },
                placeholder = "AEX 1234",
                error = motorcycleFieldError(ui.error, "Enter a registration number"),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(RidersSpacing.md)) {
                RidersTextField(
                    label = "Make",
                    value = ui.draft.make,
                    onValueChange = { onDraft(ui.draft.copy(make = it)) },
                    placeholder = "Honda",
                    error = motorcycleFieldError(ui.error, "Enter a make"),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words),
                    modifier = Modifier.weight(1f),
                )
                RidersTextField(
                    label = "Model",
                    value = ui.draft.model,
                    onValueChange = { onDraft(ui.draft.copy(model = it)) },
                    placeholder = "Ace",
                    error = motorcycleFieldError(ui.error, "Enter a model"),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words),
                    modifier = Modifier.weight(1f),
                )
            }
            RidersTextField(
                label = "Colour",
                value = ui.draft.colour,
                onValueChange = { onDraft(ui.draft.copy(colour = it)) },
                placeholder = "Black",
                error = motorcycleFieldError(ui.error, "Enter a colour"),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words),
            )
            RidersPrimaryButton(
                label = if (registration) "Continue" else if (editing) "Save changes" else "Save bike",
                onClick = if (registration) onContinue else onSave,
                enabled = !ui.savingMotorcycle,
                loading = ui.savingMotorcycle,
                loadingLabel = "Saving",
                modifier = Modifier.fillMaxWidth(),
            )
            if (!registration) {
                RidersSecondaryButton(
                    label = "Cancel",
                    onClick = onCancel,
                    enabled = !ui.savingMotorcycle,
                    tone = RidersButtonTone.Danger,
                    bordered = false,
                    containerColor = RidersColors.dangerSurface,
                    contentColor = RidersColors.destructive,
                    regular = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
        }
    }
}

@Composable
private fun MotorcycleChoice(
    motorcycle: MotorcycleDetails,
    selected: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
    onRemove: (() -> Unit)? = null,
    removeEnabled: Boolean = true,
) {
    val pending = motorcycle.verificationStatus != "VERIFIED" &&
        motorcycle.verificationStatus != "REJECTED" &&
        motorcycle.verificationStatus != "REVOKED"
    val approved = motorcycle.verificationStatus == "VERIFIED"
    val shape = RoundedCornerShape(RidersRadius.lg)
    val cardFill = when {
        pending -> Color(0xFFFFF4E5)
        approved && selected -> ActiveFill
        approved -> RidersColors.background
        selected -> RidersColors.primaryLight
        else -> RidersColors.surface
    }
    val cardBorder = when {
        pending -> Color(0xFFF3D7A1)
        approved && selected -> ActiveBorder
        approved -> InactiveBorder
        selected -> ActiveBorder
        else -> RidersColors.border
    }
    Row(
        Modifier
            .fillMaxWidth()
            .shadow(
                elevation = if (enabled) 6.dp else 0.dp,
                shape = shape,
                ambientColor = RidersColors.shadow,
                spotColor = RidersColors.shadow,
            )
            .clip(shape)
            .background(cardFill)
            .border(1.dp, cardBorder, shape)
            .padding(horizontal = RidersSpacing.lg, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(RidersSpacing.md),
    ) {
        Row(
            Modifier
                .weight(1f)
                .align(Alignment.CenterVertically)
                .clip(RoundedCornerShape(RidersRadius.md))
                .clickable(enabled = enabled, onClick = onClick),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(RidersSpacing.md),
        ) {
        Box(
            Modifier
                .size(40.dp)
                .clip(RoundedCornerShape(RidersRadius.md))
                .background(
                    when {
                        pending -> Color(0xFFFFE8C2)
                        approved && selected -> Color(0xFFFFFFFF)
                        approved -> Color(0xFFE6E8EB)
                        selected -> RidersColors.background
                        else -> Color(0xFFDDF3E8)
                    },
                ),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                painter = painterResource(R.drawable.ic_mdi_motorbike),
                contentDescription = null,
                modifier = Modifier.size(24.dp),
                tint = when {
                    pending -> Color(0xFFB86E00)
                    approved && selected -> ActiveGreen
                    approved -> InactiveGrey
                    else -> RidersColors.primaryDark
                },
            )
        }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(RidersSpacing.xs),
                ) {
                    Text(
                        motorcycle.registrationNumber,
                        style = RidersType.heading,
                        color = RidersColors.text,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (selected) {
                        Text(
                            "Active",
                            style = RidersType.captionStrong,
                            color = if (approved) ActiveGreen else RidersColors.primaryDark,
                            modifier = Modifier
                                .clip(RoundedCornerShape(RidersRadius.pill))
                                .background(RidersColors.background)
                                .padding(horizontal = RidersSpacing.sm, vertical = 2.dp),
                        )
                    }
                }
                Text(
                    motorcycleName(motorcycle.make, motorcycle.model),
                    style = RidersType.body,
                    color = RidersColors.textSecondary,
                )
                if (!selected && !canSelectMotorcycle(motorcycle.verificationStatus, motorcycle.isActive)) {
                    Text(
                        motorcycleStatusTitle(motorcycle.verificationStatus),
                        style = RidersType.caption,
                        color = if (pending) Color(0xFFB86E00) else RidersColors.textSecondary,
                    )
                }
            }
        }
        if (onRemove != null) {
            Box(
                Modifier
                    .size(40.dp)
                    .clip(CircleShape)
                    .clickable(enabled = removeEnabled, role = Role.Button, onClick = onRemove),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    painter = painterResource(R.drawable.ic_trash_can_outline),
                    contentDescription = "Remove motorbike",
                    modifier = Modifier.size(20.dp),
                    tint = RidersColors.destructive,
                )
            }
        }
    }
}

private val ActiveFill = Color(0xFFD4EFE0)
private val ActiveBorder = Color(0xFFB7DCC8)
private val ActiveGreen = RidersColors.primary
private val InactiveBorder = Color(0xFFD8DDE3)
private val InactiveGrey = Color(0xFF9AA3AB)

private fun motorcycleFieldError(message: String?, expected: String): String? {
    return message?.takeIf { it == expected }
}

@Composable
private fun StatusStep(ui: OnboardingUi, onHome: () -> Unit) {
    val onboarding = ui.onboarding ?: return
    val account = accountApplicationCheck(onboarding.approvalStatus)
    val licence = licenceApplicationCheck(
        verificationStatus = onboarding.licenceVerificationStatus,
        reviewStatus = ui.licence?.reviewStatus,
        submitted = ui.licence != null,
    )
    val motorbike = motorbikeApplicationCheck(
        verificationStatuses = ui.motorcycles.map { it.verificationStatus },
        verifiedCount = onboarding.verifiedMotorcycleCount,
        activeVerified = onboarding.activeVerifiedMotorcycle,
    )
    StepHeading(
        title = "Approval status",
        subtitle = "Track the progress of your application.",
    )
    RidersCard(prominent = true, itemSpacing = RidersSpacing.xl) {
        StatusLine(
            icon = R.drawable.ic_nav_profile,
            label = "Account",
            value = if (account == ApplicationCheck.Rejected) "Not approved" else applicationCheckLabel(account),
            check = account,
        )
        StatusLine(
            icon = R.drawable.ic_card,
            label = "Driving licence",
            value = applicationCheckLabel(licence),
            check = licence,
        )
        StatusLine(
            icon = R.drawable.ic_motorbike,
            label = "Motorbike",
            value = applicationCheckLabel(motorbike),
            check = motorbike,
        )
    }
    Text(
        applicationProgressMessage(
            account,
            licence,
            motorbike,
            activeVerifiedMotorcycle = onboarding.activeVerifiedMotorcycle,
        ),
        style = RidersType.body,
        color = RidersColors.text,
    )
    RidersPrimaryButton(label = "Done", onClick = onHome, modifier = Modifier.fillMaxWidth())
    Spacer(Modifier.height(RidersSpacing.sm))
}

private fun readLicence(resolver: android.content.ContentResolver, uri: Uri): ByteArray? {
    return try {
        resolver.openInputStream(uri)?.use { stream -> readAtMost(stream, LICENCE_IMAGE_MAX_BYTES + 1) }
    } catch (_: SecurityException) {
        null
    }
}

