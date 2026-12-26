package com.riders.rider.core.design

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.riders.rider.R

@Composable
fun RidersFilterMenu(
    label: String,
    contentDescription: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val shape = RoundedCornerShape(RidersRadius.pill)
    Row(
        modifier
            .clip(shape)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = RidersSpacing.md, vertical = RidersSpacing.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(RidersSpacing.xs),
    ) {
        Image(
            painterResource(R.drawable.ic_filter),
            contentDescription = contentDescription,
            modifier = Modifier.size(18.dp),
            colorFilter = ColorFilter.tint(RidersColors.text),
        )
        Text(
            label,
            style = RidersType.caption.copy(fontWeight = FontWeight.SemiBold),
            color = RidersColors.text,
            maxLines = 1,
        )
        Image(
            painterResource(R.drawable.ic_chevron_down),
            contentDescription = null,
            modifier = Modifier.size(18.dp),
            colorFilter = ColorFilter.tint(RidersColors.textSecondary),
        )
    }
}

@Composable
fun RidersChoiceSheet(
    visible: Boolean,
    title: String,
    onDismiss: () -> Unit,
    options: @Composable () -> Unit,
) {
    val sheetShape = RoundedCornerShape(topStart = RidersRadius.xl, topEnd = RidersRadius.xl)
    RidersBottomSheet(visible = visible, onDismiss = onDismiss, handle = false) {
        Column(
            Modifier
                .fillMaxWidth()
                .clip(sheetShape)
                .background(RidersColors.background)
                .padding(RidersSpacing.lg),
            verticalArrangement = Arrangement.spacedBy(RidersSpacing.sm),
        ) {
            Text(title, style = RidersType.heading, color = RidersColors.text)
            options()
        }
    }
}

@Composable
fun RidersSheetOption(
    label: String,
    icon: Int,
    selected: Boolean,
    onClick: () -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(RidersRadius.md))
            .background(if (selected) RidersColors.surface else RidersColors.background)
            .clickable(role = Role.RadioButton, onClick = onClick)
            .semantics { this.selected = selected }
            .padding(vertical = RidersSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(RidersSpacing.md),
    ) {
        Image(
            painterResource(icon),
            contentDescription = null,
            modifier = Modifier.size(20.dp),
            colorFilter = ColorFilter.tint(if (selected) RidersColors.primaryDark else RidersColors.textSecondary),
        )
        Text(
            label,
            style = RidersType.body.copy(fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal),
            color = if (selected) RidersColors.primaryDark else RidersColors.text,
            modifier = Modifier.weight(1f),
        )
        Box(
            Modifier
                .size(22.dp)
                .clip(CircleShape)
                .background(if (selected) RidersColors.primary else RidersColors.background)
                .border(1.dp, if (selected) RidersColors.primary else RidersColors.border, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            if (selected) {
                Image(
                    painterResource(R.drawable.ic_check),
                    contentDescription = null,
                    modifier = Modifier.size(14.dp),
                    colorFilter = ColorFilter.tint(RidersColors.textInverse),
                )
            }
        }
    }
}
