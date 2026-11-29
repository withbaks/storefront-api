import { Controller, Get, Param } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/roles.decorator';
import { ApiSuccessResponseDto } from '../common/dto/api-response';
import { ShippingService } from './shipping.service';

@ApiTags('shipping')
@Controller('shipping')
export class ShippingController {
  constructor(private readonly shippingService: ShippingService) {}

  @Public()
  @Get('methods')
  @ApiOkResponse({ type: ApiSuccessResponseDto })
  listMethods() {
    return this.shippingService.listActive();
  }

  @Public()
  @Get('methods/:id')
  @ApiOkResponse({ type: ApiSuccessResponseDto })
  getMethod(@Param('id') id: string) {
    return this.shippingService.getById(id, { activeOnly: true });
  }
}
