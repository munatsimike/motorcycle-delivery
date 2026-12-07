import { Controller, Get, Header } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { manualPriceBookingsEnabled } from './manual-price.js';
import { serviceAreaMode } from './service-area.js';

@ApiTags('Service area')
@Controller('service-area')
export class ServiceAreaController {
  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Read the configured address and delivery coverage' })
  @ApiOkResponse({ description: 'worldwide covers any valid coordinate. zimbabwe restores the Zimbabwe polygon.' })
  current(): { mode: 'worldwide' | 'zimbabwe'; manualPriceBookings: boolean } {
    return { mode: serviceAreaMode(), manualPriceBookings: manualPriceBookingsEnabled() };
  }
}
