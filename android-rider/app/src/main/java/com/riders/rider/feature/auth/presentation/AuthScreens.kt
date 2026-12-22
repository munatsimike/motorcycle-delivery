package com.riders.rider.feature.auth.presentation

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.riders.rider.core.design.RiderTheme
import com.riders.rider.core.design.RidersColors
import com.riders.rider.core.design.RidersFailureNotice
import com.riders.rider.core.design.RidersTransientNotice
import com.riders.rider.core.design.NetworkLink
import com.riders.rider.core.design.NotificationSnackbarHost
import com.riders.rider.core.design.NotificationMessage
import com.riders.rider.core.design.SnackbarSeverity
import com.riders.rider.core.design.RiderNetwork
import com.riders.rider.core.design.isConnectionFailure
import com.riders.rider.core.design.RidersPrimaryButton
import com.riders.rider.core.design.RidersRadius
import com.riders.rider.core.design.RidersSecondaryButton
import com.riders.rider.core.design.RidersSpacing
import com.riders.rider.core.design.RidersTextField
import com.riders.rider.core.design.ridersFocusRing
import com.riders.rider.core.design.ridersFieldTextStyle
import com.riders.rider.core.design.RidersType
import com.riders.rider.BuildConfig
import com.riders.rider.R
import com.riders.rider.core.design.RidersBrandLogo
import com.riders.rider.core.design.RidersBrandMark
import com.riders.rider.core.design.rememberRidersMotion
import com.riders.rider.core.design.PhoneWithFlag
import com.riders.rider.core.design.ZimbabweFlag
import com.riders.rider.feature.auth.domain.OTP_BOX_COUNT
import com.riders.rider.feature.auth.domain.showsSignedOutDialog
import com.riders.rider.feature.auth.domain.isSessionSignInNotice
import com.riders.rider.feature.auth.domain.fitOtpDigits
import com.riders.rider.feature.auth.domain.isVerificationCode
import com.riders.rider.feature.auth.domain.looksLikeDutchTestNumber
import com.riders.rider.feature.auth.domain.riderPhoneEntry
private val WelcomeBackdrop = Color(0xFFF1F7F3)

@Composable
fun WelcomeScreen(onSignIn: () -> Unit, onRegister: () -> Unit) {
    val motion = rememberRidersMotion()
    val animateHero = motion.enabled && !LocalInspectionMode.current
    val heroEntrance = remember { Animatable(if (animateHero) 0f else 1f) }
    LaunchedEffect(animateHero) {
        if (animateHero) {
            heroEntrance.animateTo(
                targetValue = 1f,
                animationSpec = tween(
                    durationMillis = motion.duration(900),
                    easing = CubicBezierEasing(0.22f, 1f, 0.36f, 1f),
                ),
            )
        } else {
            heroEntrance.snapTo(1f)
        }
    }
    Column(
        Modifier
            .fillMaxSize()
            .background(WelcomeBackdrop)
            .statusBarsPadding(),
    ) {
        Box(
            Modifier
                .fillMaxWidth()
                .padding(top = RidersSpacing.xxl),
            contentAlignment = Alignment.Center,
        ) {
            RidersBrandLogo()
        }
        BoxWithConstraints(
            Modifier
                .weight(1f)
                .fillMaxWidth(),
        ) {
            // Shift the hero without changing its size.
            Box(
                Modifier
                    .fillMaxSize()
                    .offset(y = maxHeight * -0.08f),
                contentAlignment = Alignment.BottomCenter,
            ) {
                Image(
                    painter = painterResource(R.drawable.rider_cutout),
                    contentDescription = null,
                    modifier = Modifier
                        .fillMaxWidth(0.83f)
                        .fillMaxHeight(0.85f)
                        .graphicsLayer {
                            val progress = heroEntrance.value
                            alpha = progress
                            translationX = -20.dp.toPx() * (1f - progress)
                        },
                    contentScale = ContentScale.Fit,
                    alignment = Alignment.BottomCenter,
                )
            }
        }
        Column(
            Modifier
                .fillMaxWidth()
                .background(RidersColors.background)
                .navigationBarsPadding()
                .padding(bottom = RidersSpacing.lg),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                "Fast, Safe, and Always\nOn Time",
                modifier = Modifier
                    .fillMaxWidth()
                    .background(Brush.verticalGradient(listOf(WelcomeBackdrop, RidersColors.background)))
                    .padding(horizontal = RidersSpacing.lg)
                    .padding(top = RidersSpacing.xl, bottom = RidersSpacing.md),
                style = RidersType.title,
                color = RidersColors.text,
                textAlign = TextAlign.Center,
            )
            Text(
                "Trusted motorcycle deliveries for quick\nand secure parcel transport.",
                modifier = Modifier.padding(horizontal = RidersSpacing.lg),
                style = RidersType.caption,
                color = RidersColors.textSecondary,
                textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(RidersSpacing.xl))
            RidersPrimaryButton(
                label = "Sign in",
                onClick = onSignIn,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = RidersSpacing.lg),
            )
            Spacer(Modifier.height(RidersSpacing.md))
            RidersSecondaryButton(
                label = "Create account",
                onClick = onRegister,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = RidersSpacing.lg),
            )
        }
    }
}

@Composable
fun SignInScreen(
    onCodeSent: (String) -> Unit,
    onCreateAccount: () -> Unit,
    notice: String? = null,
    model: SignInViewModel = hiltViewModel(),
) {
    val ui by model.ui.collectAsStateWithLifecycle()
    var phone by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(ui.completedPhone) {
        val completed = ui.completedPhone ?: return@LaunchedEffect
        onCodeSent(completed)
    }
    var noticeConsumed by rememberSaveable(notice) { mutableStateOf(false) }
    val sessionNotice = notice?.takeIf { isSessionSignInNotice(it) && !noticeConsumed }?.let {
        NotificationMessage(id = "session-sign-in", text = it, severity = SnackbarSeverity.Warning)
    }
    SignInContent(
        phone = phone,
        onPhone = { phone = it },
        loading = ui.loading,
        error = ui.error ?: notice?.takeUnless { showsSignedOutDialog(it) || isSessionSignInNotice(it) },
        sessionNotice = sessionNotice,
        onSessionNoticeConsumed = { noticeConsumed = true },
        onSubmit = { model.startWhatsAppLogin(riderPhoneEntry(phone, allowDutchTestNumbers = true)) },
        onCreateAccount = onCreateAccount,
    )
}

@Composable
fun RegisterScreen(
    onCodeSent: (String) -> Unit,
    onWhatsAppCodeSent: (String) -> Unit,
    onSignIn: () -> Unit,
    model: RegisterViewModel = hiltViewModel(),
) {
    val ui by model.ui.collectAsStateWithLifecycle()
    var phone by rememberSaveable { mutableStateOf("") }
    var consent by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(ui.completedPhone, ui.whatsapp) {
        val completed = ui.completedPhone ?: return@LaunchedEffect
        if (ui.whatsapp) onWhatsAppCodeSent(completed) else onCodeSent(completed)
    }
    RegisterContent(
        phone = phone,
        onPhone = { phone = it },
        consent = consent,
        onConsent = { consent = it },
        loading = ui.loading,
        error = ui.error,
        onSubmit = {
            model.startWhatsAppRegistration(
                riderPhoneEntry(phone, allowDutchTestNumbers = true),
                consent,
            )
        },
        onSignIn = onSignIn,
    )
}

@Composable
fun OtpScreen(
    flow: String,
    phone: String,
    onRegistrationVerified: (String, String?, String?, Boolean) -> Unit = { _, _, _, _ -> },
    onUseExistingLogin: () -> Unit = {},
    model: OtpViewModel = hiltViewModel(),
) {
    val ui by model.ui.collectAsStateWithLifecycle()
    var code by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(ui.registrationToken, ui.useExistingLogin) {
        if (ui.useExistingLogin) {
            onUseExistingLogin()
        } else {
            ui.registrationToken?.let { token ->
                onRegistrationVerified(token, ui.prefillName, ui.prefillAddress, ui.lockDetails)
            }
        }
    }
    OtpContent(
        phone = phone,
        code = code,
        onCode = { code = it },
        loading = ui.loading,
        resending = ui.resending,
        error = ui.error,
        whatsapp = flow == "whatsapp" || flow == "whatsapp_login" || flow == "login",
        secondsRemaining = ui.secondsRemaining,
        onSubmit = { model.submit(flow, phone, code) },
        onResend = { model.resend(flow, phone) },
    )
}

@Composable
private fun SignInContent(
    phone: String,
    onPhone: (String) -> Unit,
    loading: Boolean,
    error: String?,
    onSubmit: () -> Unit,
    onCreateAccount: () -> Unit,
    sessionNotice: NotificationMessage? = null,
    onSessionNoticeConsumed: (NotificationMessage) -> Unit = {},
) {
    AuthScaffold(incoming = sessionNotice, onConsumed = onSessionNoticeConsumed) {
        RidersBrandMark()
        Spacer(Modifier.height(RidersSpacing.xxxl))
        Text(
            "Welcome back",
            style = RidersType.title,
            color = RidersColors.text,
        )
        Spacer(Modifier.height(RidersSpacing.xs))
        Text(
            "We'll send a one-time WhatsApp code to this number.",
            style = RidersType.body,
            color = RidersColors.textSecondary,
        )
        Spacer(Modifier.height(RidersSpacing.xxl + RidersSpacing.sm))
        ZimbabwePhoneField(
            value = phone,
            onValueChange = onPhone,
            enabled = !loading,
            countryCode = if (BuildConfig.DEBUG && looksLikeDutchTestNumber(phone)) "+31" else "+263",
        )
        Text(
            "Enter a Zimbabwe mobile number.",
            style = RidersType.small,
            color = RidersColors.textSecondary,
        )
        Spacer(Modifier.height(RidersSpacing.xl))
        AuthFeedback(error = error, onRetry = onSubmit)
        RidersPrimaryButton(
            label = "Send code",
            onClick = onSubmit,
            loading = loading,
            loadingLabel = "Sending",
            modifier = Modifier.fillMaxWidth(),
        )
        AuthFooter(prompt = "New to Riders?", action = "Sign up", enabled = !loading, onClick = onCreateAccount)
    }
}

@Composable
private fun RegisterContent(
    phone: String,
    onPhone: (String) -> Unit,
    loading: Boolean,
    error: String?,
    onSubmit: () -> Unit,
    onSignIn: () -> Unit,
    consent: Boolean = false,
    onConsent: (Boolean) -> Unit = {},
) {
    AuthScaffold {
        RidersBrandMark()
        Spacer(Modifier.height(RidersSpacing.xxxl))
        Text("Create your account", style = RidersType.title, color = RidersColors.text)
        Spacer(Modifier.height(RidersSpacing.xs))
        Text(
            "We'll send one WhatsApp code. After it's verified, you'll add your name and address.",
            style = RidersType.body,
            color = RidersColors.textSecondary,
        )
        Spacer(Modifier.height(RidersSpacing.xxl + RidersSpacing.sm))
        ZimbabwePhoneField(
            value = phone,
            onValueChange = onPhone,
            enabled = !loading,
            countryCode = if (BuildConfig.DEBUG && looksLikeDutchTestNumber(phone)) "+31" else "+263",
            revealOnFocus = true,
        )
        Spacer(Modifier.height(RidersSpacing.lg))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(checked = consent, onCheckedChange = onConsent, enabled = !loading)
            Text(
                "I agree to receive WhatsApp authentication messages.",
                style = RidersType.small,
                color = RidersColors.text,
                modifier = Modifier.weight(1f),
            )
        }
        Spacer(Modifier.height(RidersSpacing.xl))
        AuthFeedback(error = error, onRetry = onSubmit)
        RidersPrimaryButton(
            label = "Create account",
            onClick = onSubmit,
            loading = loading,
            loadingLabel = "Creating",
            modifier = Modifier.fillMaxWidth(),
        )
        AuthFooter(prompt = "Already have an account?", action = "Sign in", enabled = !loading, onClick = onSignIn)
    }
}

@Composable
fun AccountScreen(model: AccountViewModel = hiltViewModel()) {
    val ui by model.ui.collectAsStateWithLifecycle()
    var name by rememberSaveable { mutableStateOf(model.initialName) }
    var address by rememberSaveable { mutableStateOf(model.initialAddress) }
    AccountContent(
        phone = model.phone,
        name = name,
        onName = { name = it },
        address = address,
        onAddress = { address = it },
        locked = model.lockDetails,
        loading = ui.loading,
        error = ui.error,
        onSubmit = { model.submit(name, address) },
    )
}

@Composable
private fun AccountContent(
    phone: String,
    name: String,
    onName: (String) -> Unit,
    address: String,
    onAddress: (String) -> Unit,
    locked: Boolean,
    loading: Boolean,
    error: String?,
    onSubmit: () -> Unit,
) {
    var nameFocused by remember { mutableStateOf(false) }
    val addressSearch: AddressSearchViewModel = hiltViewModel()
    val addressTaps = remember { AddressSuggestionTapScope() }
    AuthScaffold(
        keepStatusBarClear = true,
        modifier = Modifier.addressSuggestionTaps(
            addressTaps,
            onDismiss = { addressSearch.dismiss(address) },
            onReopen = { addressSearch.reopen(address) },
        ),
    ) { viewportHeight ->
        RidersBrandMark()
        Spacer(Modifier.height(RidersSpacing.xxxl))
        Text(
            if (locked) "Finish your rider profile" else "Finish your account",
            style = RidersType.title,
            color = RidersColors.text,
        )
        Spacer(Modifier.height(RidersSpacing.md))
        Text(
            if (locked) "Your name stays with this account. Add the address for your rider profile."
            else "This number is verified and stays with this account.",
            style = RidersType.body,
            color = RidersColors.textSecondary,
        )
        Spacer(Modifier.height(RidersSpacing.xl))
        Column(
            Modifier
                .fillMaxWidth()
                .background(RidersColors.surface, RoundedCornerShape(RidersRadius.md))
                .padding(RidersSpacing.lg),
        ) {
            Text("Verified mobile number", style = RidersType.caption, color = RidersColors.textSecondary)
            Spacer(Modifier.height(RidersSpacing.xs))
            PhoneWithFlag(phone, style = RidersType.bodyStrong, color = RidersColors.text)
        }
        Spacer(Modifier.height(RidersSpacing.xl))
        RidersTextField(
            label = "Full name",
            value = name,
            onValueChange = onName,
            modifier = Modifier.onFocusChanged { nameFocused = it.hasFocus }
                .revealFocusedContent(nameFocused && !loading && !locked),
            placeholder = "e.g. John Muti",
            enabled = !loading && !locked,
            keyboardOptions = KeyboardOptions(
                capitalization = KeyboardCapitalization.Words,
                imeAction = ImeAction.Next,
            ),
            bringIntoViewOnFocus = false,
        )
        RegistrationAddressField(
            value = address,
            onValueChange = onAddress,
            enabled = !loading,
            placeholder = "12 Samora Machel Avenue",
            imeAction = ImeAction.Done,
            registrationViewportHeight = viewportHeight,
            model = addressSearch,
            tapScope = addressTaps,
        )
        Spacer(Modifier.height(RidersSpacing.sm))
        AuthFeedback(error = error, onRetry = onSubmit)
        RidersPrimaryButton(
            label = "Create account",
            onClick = onSubmit,
            loading = loading,
            loadingLabel = "Creating",
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
private fun OtpContent(
    phone: String,
    code: String,
    onCode: (String) -> Unit,
    loading: Boolean,
    error: String?,
    onSubmit: () -> Unit,
    whatsapp: Boolean = false,
    secondsRemaining: Int = 0,
    resending: Boolean = false,
    onResend: () -> Unit = {},
) {
    AuthScaffold {
        Text("Verify your number", style = RidersType.title, color = RidersColors.text)
        Spacer(Modifier.height(RidersSpacing.md))
        Text(
            "Enter the WhatsApp code sent to $phone.",
            style = RidersType.body,
            color = RidersColors.textSecondary,
        )
        Spacer(Modifier.height(RidersSpacing.xxl))
        OtpCodeField(value = code, onValueChange = onCode, enabled = !loading, error = error != null && !isConnectionFailure(error))
        Spacer(Modifier.height(RidersSpacing.lg))
        AuthFeedback(error = error, onRetry = onSubmit)
        RidersPrimaryButton(
            label = "Verify",
            onClick = onSubmit,
            enabled = isVerificationCode(code) && !resending,
            loading = loading,
            loadingLabel = "Checking",
            modifier = Modifier.fillMaxWidth(),
        )
        if (whatsapp) {
            Spacer(Modifier.height(RidersSpacing.md))
            val resendLabel = if (secondsRemaining > 0) {
                "Send another code in ${secondsRemaining}s"
            } else {
                "Send another code"
            }
            RidersSecondaryButton(
                label = resendLabel,
                onClick = onResend,
                enabled = !loading && !resending && secondsRemaining == 0,
                loading = resending,
                loadingLabel = "Sending",
                bordered = false,
                containerColor = RidersColors.primaryLight,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

@Composable
private fun AuthFeedback(error: String?, onRetry: (() -> Unit)? = null) {
    when {
        error != null && isConnectionFailure(error) -> RidersTransientNotice(error)
        error != null -> {
            RidersFailureNotice(message = error, onRetry = onRetry)
            Spacer(Modifier.height(RidersSpacing.lg))
        }
    }
}

@Composable
private fun AuthFooter(prompt: String, action: String, enabled: Boolean, onClick: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(top = RidersSpacing.xxl),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(prompt, style = RidersType.caption, color = RidersColors.textSecondary)
        Spacer(Modifier.width(RidersSpacing.sm))
        Text(
            action,
            style = RidersType.captionStrong,
            color = RidersColors.primary,
            modifier = Modifier
                .defaultMinSize(minHeight = 48.dp)
                .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
                .padding(vertical = RidersSpacing.md),
        )
    }
}

@Composable
private fun ZimbabwePhoneField(
    value: String,
    onValueChange: (String) -> Unit,
    enabled: Boolean,
    countryCode: String = "+263",
    revealOnFocus: Boolean = false,
) {
    val interaction = remember { MutableInteractionSource() }
    val focused by interaction.collectIsFocusedAsState()
    val shape = RoundedCornerShape(RidersRadius.md)
    val borderColor = if (focused) RidersColors.primary else RidersColors.border
    val reveal = if (revealOnFocus) Modifier.revealFocusedContent(focused && enabled) else Modifier
    Column(
        Modifier.fillMaxWidth()
            .then(reveal)
            .semantics { contentDescription = "Zimbabwe mobile number" },
    ) {
        Text("WhatsApp number", style = RidersType.captionStrong, color = RidersColors.text)
        Spacer(Modifier.height(RidersSpacing.md))
        Row(
            Modifier
                .fillMaxWidth()
                .defaultMinSize(minHeight = 58.dp)
                .ridersFocusRing(focused && enabled)
                .background(if (enabled) RidersColors.background else RidersColors.surface, shape)
                .border(if (focused) 2.dp else 1.dp, borderColor, shape)
                .padding(horizontal = RidersSpacing.lg, vertical = RidersSpacing.lg),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (countryCode == "+263") {
                ZimbabweFlag()
                Spacer(Modifier.width(RidersSpacing.sm))
            }
            Text(
                countryCode,
                style = RidersType.bodyStrong,
                color = RidersColors.text,
                modifier = Modifier.semantics { contentDescription = "Country code $countryCode" },
            )
            Box(
                Modifier
                    .padding(horizontal = RidersSpacing.md)
                    .width(1.dp)
                    .height(24.dp)
                    .background(RidersColors.border),
            )
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                modifier = Modifier
                    .weight(1f)
                    .semantics { contentType = ContentType.PhoneNumber },
                enabled = enabled,
                textStyle = ridersFieldTextStyle(if (enabled) RidersColors.text else RidersColors.textSecondary),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone, imeAction = ImeAction.Done),
                singleLine = true,
                interactionSource = interaction,
                cursorBrush = SolidColor(RidersColors.primary),
                decorationBox = { inner ->
                    Box(contentAlignment = Alignment.CenterStart) {
                        if (value.isEmpty()) {
                            Text(
                                if (countryCode == "+31") "612345678" else "771234567",
                                style = ridersFieldTextStyle(RidersColors.textSecondary),
                            )
                        }
                        inner()
                    }
                },
            )
        }
        Spacer(Modifier.height(RidersSpacing.md))
    }
}

@Composable
private fun OtpCodeField(
    value: String,
    onValueChange: (String) -> Unit,
    enabled: Boolean,
    error: Boolean,
) {
    val focus = remember { FocusRequester() }
    var focused by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { focus.requestFocus() }
    BasicTextField(
        value = value,
        onValueChange = { next -> onValueChange(fitOtpDigits(next)) },
        modifier = Modifier
            .fillMaxWidth()
            .height(48.dp)
            .clipToBounds()
            .focusRequester(focus)
            .onFocusChanged { focused = it.isFocused }
            .semantics {
                contentDescription = "Verification code"
                contentType = ContentType.SmsOtpCode
            },
        enabled = enabled,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done),
        singleLine = true,
        textStyle = ridersFieldTextStyle(Color.Transparent).copy(fontSize = 1.sp),
        cursorBrush = SolidColor(Color.Transparent),
        decorationBox = { inner ->
            Box {
                OtpDigitRow(value = value, focused = focused, enabled = enabled, error = error)
                Box(Modifier.size(0.dp).clipToBounds()) { inner() }
            }
        },
    )
}

@Composable
private fun OtpDigitRow(
    value: String,
    focused: Boolean,
    enabled: Boolean,
    error: Boolean,
) {
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(RidersSpacing.sm),
    ) {
        repeat(OTP_BOX_COUNT) { index ->
            val digit = value.getOrNull(index)?.toString().orEmpty()
            val active = focused && enabled && index == value.length.coerceAtMost(OTP_BOX_COUNT - 1) && value.length < OTP_BOX_COUNT
            val shape = RoundedCornerShape(RidersRadius.md)
            val borderColor = when {
                error -> RidersColors.error
                active || digit.isNotEmpty() -> RidersColors.primary
                else -> RidersColors.border
            }
            Box(
                Modifier
                    .weight(1f)
                    .height(48.dp)
                    .background(RidersColors.background, shape)
                    .border(if (error || active) 2.dp else 1.dp, borderColor, shape),
                contentAlignment = Alignment.Center,
            ) {
                Text(digit, style = RidersType.heading, color = RidersColors.text)
            }
        }
    }
}

@Composable
private fun AuthScaffold(
    incoming: NotificationMessage? = null,
    onConsumed: (NotificationMessage) -> Unit = {},
    keepStatusBarClear: Boolean = false,
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.(Dp) -> Unit,
) {
    val link by RiderNetwork.link.collectAsStateWithLifecycle()
    Box(modifier.fillMaxSize().background(RidersColors.background).imePadding()) {
        NotificationSnackbarHost(
            incoming = incoming,
            onConsumed = onConsumed,
            suppress = link == NetworkLink.Disconnected,
        ) {
            val statusBarPadding = Modifier.statusBarsPadding()
            BoxWithConstraints(Modifier.fillMaxSize().then(if (keepStatusBarClear) statusBarPadding else Modifier)) {
                val viewportHeight = maxHeight
                Column(
                    Modifier
                        .fillMaxSize()
                        .verticalScroll(rememberScrollState())
                        .then(if (keepStatusBarClear) Modifier else statusBarPadding)
                        .navigationBarsPadding()
                        .padding(horizontal = RidersSpacing.lg)
                        .padding(top = RidersSpacing.lg, bottom = RidersSpacing.xxl),
                ) {
                    content(viewportHeight)
                }
            }
        }
    }
}

@Preview(name = "Welcome", showBackground = true, widthDp = 360)
@Composable
private fun PreviewWelcome() {
    RiderTheme { WelcomeScreen(onSignIn = {}, onRegister = {}) }
}

@Preview(name = "Sign in", showBackground = true, widthDp = 360)
@Composable
private fun PreviewSignIn() {
    RiderTheme {
        SignInContent("771234567", {}, false, null, {}, {})
    }
}

@Preview(name = "Sign in error", showBackground = true, widthDp = 360)
@Composable
private fun PreviewSignInError() {
    RiderTheme {
        SignInContent("", {}, false, "Enter a valid mobile number.", {}, {})
    }
}

@Preview(name = "Sign in loading", showBackground = true, widthDp = 360)
@Composable
private fun PreviewSignInLoading() {
    RiderTheme {
        SignInContent("771234567", {}, true, null, {}, {})
    }
}

@Preview(name = "Register", showBackground = true, widthDp = 360)
@Composable
private fun PreviewRegister() {
    RiderTheme {
        RegisterContent("771234567", {}, false, null, {}, {})
    }
}

@Preview(name = "Register network", showBackground = true, widthDp = 360)
@Composable
private fun PreviewRegisterNetwork() {
    RiderTheme {
        RegisterContent(
            "771234567",
            {},
            false,
            "Network request failed. Check your connection and try again.",
            {},
            {},
        )
    }
}

@Preview(name = "OTP", showBackground = true, widthDp = 360)
@Composable
private fun PreviewOtp() {
    RiderTheme {
        OtpContent("+263771234567", "123", {}, false, null, {})
    }
}

@Preview(name = "OTP invalid", showBackground = true, widthDp = 360)
@Composable
private fun PreviewOtpInvalid() {
    RiderTheme {
        OtpContent("+263771234567", "123456", {}, false, "Verification code is invalid", {})
    }
}

@Preview(name = "OTP session", showBackground = true, widthDp = 360)
@Composable
private fun PreviewOtpSession() {
    RiderTheme {
        OtpContent(
            "+263771234567",
            "123456",
            {},
            false,
            "Your session could not be saved on this device.",
            {},
        )
    }
}

@Preview(name = "Small phone", showBackground = true, widthDp = 320, fontScale = 1.3f)
@Composable
private fun PreviewSmallAuth() {
    RiderTheme {
        SignInContent("771234567", {}, false, null, {}, {})
    }
}
