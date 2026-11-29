import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { DisplayCurrency } from '../common/decorators/display-currency.decorator';
import { Public } from '../common/decorators/roles.decorator';
import { ListProductsQueryDto } from './dto/list-products.dto';
import { ProductsService } from './products.service';

@ApiTags('products')
@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'List active products (prices converted for display currency)' })
  @ApiQuery({ name: 'currency', required: false, example: 'GBP' })
  @ApiHeader({ name: 'Accept-Currency', required: false })
  list(@Query() query: ListProductsQueryDto, @DisplayCurrency() currency?: string) {
    return this.productsService.listPublic(query, currency);
  }

  @Public()
  @Get(':slug')
  @ApiOperation({ summary: 'Get product by slug with variants' })
  @ApiQuery({ name: 'currency', required: false, example: 'GBP' })
  @ApiHeader({ name: 'Accept-Currency', required: false })
  bySlug(@Param('slug') slug: string, @DisplayCurrency() currency?: string) {
    return this.productsService.findBySlug(slug, currency);
  }
}
