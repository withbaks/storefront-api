import { Controller, Get, Param, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { Public } from '../common/decorators/roles.decorator';
import { StorageService } from './storage.service';

@ApiTags('media')
@Controller('media')
export class MediaController {
  constructor(private readonly storage: StorageService) {}

  /**
   * Redirects to a short-lived signed GET when S3_PRIVATE_READS is on,
   * otherwise redirects to the public object URL.
   */
  @Public()
  @Get('products/:file')
  async getProductObject(@Param('file') file: string, @Res() res: Response) {
    const url = await this.storage.resolveReadUrl(`products/${file}`);
    return res.redirect(302, url);
  }

  @Public()
  @Get('collections/:file')
  async getCollectionObject(@Param('file') file: string, @Res() res: Response) {
    const url = await this.storage.resolveReadUrl(`collections/${file}`);
    return res.redirect(302, url);
  }

  @Public()
  @Get('library/:file')
  async getLibraryObject(@Param('file') file: string, @Res() res: Response) {
    const url = await this.storage.resolveReadUrl(`media/${file}`);
    return res.redirect(302, url);
  }

  @Public()
  @Get('custom-requests/:file')
  async getCustomRequestObject(@Param('file') file: string, @Res() res: Response) {
    const url = await this.storage.resolveReadUrl(`custom-requests/${file}`);
    return res.redirect(302, url);
  }
}
