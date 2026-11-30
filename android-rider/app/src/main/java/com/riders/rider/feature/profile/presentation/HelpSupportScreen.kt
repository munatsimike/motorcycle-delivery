package com.riders.rider.feature.profile.presentation

import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.riders.rider.R
import com.riders.rider.core.design.LocalAppDark
import com.riders.rider.core.design.RidersColors
import com.riders.rider.core.design.RidersSpacing
import com.riders.rider.core.design.RidersType

private const val SUPPORT_PHONE = "+263772569226"

@Composable
fun HelpSupportScreen(onBack: () -> Unit) {
    val context = LocalContext.current
    fun openContact(action: String, uri: String) {
        runCatching { context.startActivity(Intent(action, Uri.parse(uri))) }
            .onFailure { Toast.makeText(context, "Unable to open contact. Please try again.", Toast.LENGTH_SHORT).show() }
    }
    Column(Modifier.fillMaxSize().background(RidersColors.background).statusBarsPadding().navigationBarsPadding()) {
        Box(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = RidersSpacing.lg), contentAlignment = Alignment.Center) {
            Text("Help & Support", style = RidersType.heading, color = RidersColors.text, textAlign = TextAlign.Center)
            Box(Modifier.align(Alignment.CenterStart).size(48.dp).clip(CircleShape)
                .clickable(role = Role.Button, onClick = onBack), contentAlignment = Alignment.Center) {
                Icon(painterResource(R.drawable.ic_chevron_left), "Back", tint = RidersColors.text, modifier = Modifier.size(28.dp))
            }
        }
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(RidersSpacing.xl)) {
            val shape = RoundedCornerShape(14.dp)
            Column(
                Modifier.fillMaxWidth().border(1.dp, RidersColors.border, shape).padding(RidersSpacing.xl),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(RidersSpacing.sm),
            ) {
                Text("+263 77 256 9226", style = RidersType.heading, color = RidersColors.text, textAlign = TextAlign.Center)
                Text("Need help? Call or message us on WhatsApp.", style = RidersType.caption,
                    color = RidersColors.textSecondary, textAlign = TextAlign.Center)
                Spacer(Modifier.height(RidersSpacing.lg))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(RidersSpacing.md)) {
                    SupportAction("Call", R.drawable.ic_phone_outline, Modifier.weight(1f)) {
                        openContact(Intent.ACTION_DIAL, "tel:$SUPPORT_PHONE")
                    }
                    SupportAction("WhatsApp", R.drawable.ic_whatsapp, Modifier.weight(1f)) {
                        openContact(Intent.ACTION_VIEW, "https://wa.me/${SUPPORT_PHONE.removePrefix("+")}")
                    }
                }
            }
        }
    }
}

@Composable
private fun SupportAction(label: String, icon: Int, modifier: Modifier, onClick: () -> Unit) {
    val dark = LocalAppDark.current
    Column(modifier.clip(RoundedCornerShape(12.dp)).clickable(role = Role.Button, onClick = onClick)
        .padding(vertical = RidersSpacing.sm), horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(RidersSpacing.sm)) {
        Box(Modifier.size(52.dp).clip(CircleShape).background(if (dark) Color(0xFF2C3431) else Color(0xFFF1F3F4)),
            contentAlignment = Alignment.Center) {
            Icon(painterResource(icon), null, tint = if (dark) RidersColors.text else Color(0xFF111111), modifier = Modifier.size(24.dp))
        }
        Text(label, style = RidersType.bodyStrong, color = RidersColors.text)
    }
}
