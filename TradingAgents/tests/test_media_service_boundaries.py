import unittest

from tradingagents import media_service
from tradingagents.media_service import pipeline as media_pipeline
from tradingagents.media_service import studio as media_studio
from tradingagents.service import video_pipeline as service_video_pipeline
from tradingagents.service import video_studio as service_video_studio


class MediaServiceBoundaryTests(unittest.TestCase):
    def test_media_service_package_exports_video_entrypoints(self):
        self.assertTrue(callable(media_service.generate_and_publish_stock_video))
        self.assertTrue(callable(media_service.render_video_studio_page))
        self.assertTrue(callable(media_service.create_video_studio_package))

    def test_service_video_pipeline_is_a_compatibility_reexport(self):
        self.assertIs(
            service_video_pipeline.generate_and_publish_stock_video,
            media_pipeline.generate_and_publish_stock_video,
        )

    def test_service_video_studio_keeps_wrapper_and_shared_exports(self):
        self.assertTrue(callable(service_video_studio.create_video_studio_package))
        self.assertIs(service_video_studio.render_video_studio_page, media_studio.render_video_studio_page)
        self.assertIs(service_video_studio.discover_video_packages, media_studio.discover_video_packages)
        self.assertTrue(callable(service_video_studio.capture_package_screenshots))
        self.assertTrue(callable(service_video_studio.render_package_video))
        self.assertTrue(callable(service_video_studio.synthesize_package_audio))


if __name__ == "__main__":
    unittest.main()
